import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { RATE_LIMITS_RPS, USER_AGENT } from "./constants.mjs";

const DOI_RE = /^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i;
const ORCID_RE = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/i;

export class RateLimitError extends Error {
  constructor(service, message) {
    super(message || `Rate limit exceeded for ${service}`);
    this.name = "RateLimitError";
    this.service = service;
  }
}

export function normalizeDoi(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  const untArk = trimmed.match(/ark:\/67531\/(metadc\d+)/i);
  if (untArk?.[1]) {
    return `10.12794/${untArk[1].toLowerCase()}`;
  }
  const cleaned = trimmed
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/[.,;)\]]+$/, "")
    .trim();
  if (DOI_RE.test(cleaned)) {
    return cleaned.toLowerCase();
  }
  return trimmed;
}

export function isValidDoi(raw) {
  const norm = normalizeDoi(raw);
  return DOI_RE.test(norm);
}

export function extractDoiFromTextOrUrl(input) {
  const str = String(input || "").trim();
  if (!str) return "";
  if (isValidDoi(str)) return normalizeDoi(str);
  const ark = str.match(/ark:\/67531\/(metadc\d+)/i);
  if (ark?.[1]) return `10.12794/${ark[1].toLowerCase()}`;
  const m = str.match(/(10\.\d{4,9}\/[-._;()/:a-z0-9]+)/i);
  if (m?.[1]) {
    let candidate = m[1]
      .replace(/\/(?:full|download|pdf|content|view|abstract|epdf|html)(?:\.pdf)?$/i, "")
      .replace(/\.(?:full|abstract|pdf|html)$/i, "")
      .replace(/[.,;)\]]+$/, "")
      .replace(/\/+$/, "");
    // Strip bioRxiv/medRxiv/ChemRxiv version suffix from URL-embedded DOIs (e.g. 10.1101/2024.01.01.573829v1)
    if (/^10\.1101\//i.test(candidate)) {
      candidate = candidate.replace(/v\d+$/i, "");
    }
    if (isValidDoi(candidate)) return normalizeDoi(candidate);
  }
  return "";
}

export function doiPrefix(doi) {
  const norm = normalizeDoi(doi);
  const idx = norm.indexOf("/");
  return idx > 0 ? norm.slice(0, idx) : "";
}

export function normalizeOrcid(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^https?:\/\/(?:www\.)?orcid\.org\//i, "")
    .replace(/^orcid:\s*/i, "")
    .replace(/\/+$/, "")
    .toUpperCase();
  return ORCID_RE.test(cleaned) ? cleaned : "";
}

export function shortOpenAlexId(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s.replace(/^https?:\/\/openalex\.org\//i, "");
}

function isPrivateIp(host) {
  const cleaned = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (cleaned === "localhost" || cleaned.endsWith(".localhost") || cleaned.endsWith(".local")) {
    return true;
  }
  const ipVer = isIP(cleaned);
  if (ipVer === 4) {
    const parts = cleaned.split(".").map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (ipVer === 6) {
    if (cleaned === "::1" || cleaned === "::" || cleaned.startsWith("fe80:") || cleaned.startsWith("fc") || cleaned.startsWith("fd")) {
      return true;
    }
    if (cleaned.startsWith("::ffff:")) {
      return isPrivateIp(cleaned.slice(7));
    }
    return false;
  }
  return false;
}

export function assertSafePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}"; only http(s) is allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }
  if (isPrivateIp(parsed.hostname)) {
    throw new Error(`Blocked private/local host: ${parsed.hostname}`);
  }
  return parsed;
}

export function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class PoliteHttpClient {
  constructor({
    cacheDir = null,
    fetchImpl = globalThis.fetch,
    rateLimits = RATE_LIMITS_RPS,
    userAgent = USER_AGENT,
    timeoutMs = 25_000,
    retries = 3,
  } = {}) {
    this.cacheDir = cacheDir;
    this.fetchImpl = fetchImpl;
    this.rateLimits = { ...RATE_LIMITS_RPS, ...rateLimits };
    this.userAgent = userAgent;
    this.timeoutMs = timeoutMs;
    this.retries = retries;
    this._lastByService = new Map();
    this._queueByService = new Map();
  }

  async _pace(service) {
    const rps = this.rateLimits[service] || 2.0;
    const minDelayMs = Math.ceil(1000 / rps);
    const prev = this._queueByService.get(service) || Promise.resolve();
    const next = prev.then(async () => {
      const last = this._lastByService.get(service) || 0;
      const now = Date.now();
      const wait = minDelayMs - (now - last);
      if (wait > 0) await sleep(wait);
      this._lastByService.set(service, Date.now());
    });
    this._queueByService.set(service, next.catch(() => {}));
    return next;
  }

  _cachePath(service, key) {
    if (!this.cacheDir) return null;
    const hash = createHash("sha256").update(`${service}:${key}`).digest("hex");
    return join(this.cacheDir, service, `${hash}.json`);
  }

  async _readCache(service, key, ttlMs) {
    const p = this._cachePath(service, key);
    if (!p || !existsSync(p)) return null;
    try {
      const raw = JSON.parse(await readFile(p, "utf8"));
      if (ttlMs && raw.savedAt && Date.now() - raw.savedAt > ttlMs) return null;
      return raw.payload;
    } catch {
      return null;
    }
  }

  async _writeCache(service, key, payload) {
    const p = this._cachePath(service, key);
    if (!p) return;
    try {
      await mkdir(join(this.cacheDir, service), { recursive: true });
      await writeFile(p, JSON.stringify({ savedAt: Date.now(), key, payload }), "utf8");
    } catch {
      // Cache write errors are non-fatal
    }
  }

  async request(service, url, { method = "GET", headers = {}, body = undefined, cacheTtlMs = 24 * 3600 * 1000, responseType = "json", skipCache = false } = {}) {
    assertSafePublicUrl(url);
    const cacheKey = `${method}:${url}:${body ? sha256Buffer(Buffer.from(String(body))) : ""}`;
    if (method === "GET" && responseType === "json" && !skipCache) {
      const cached = await this._readCache(service, cacheKey, cacheTtlMs);
      if (cached !== null) return cached;
    }

    let lastErr = null;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      await this._pace(service);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const resp = await this.fetchImpl(url, {
          method,
          headers: {
            "User-Agent": this.userAgent,
            Accept: responseType === "json" ? "application/json" : "*/*",
            ...headers,
          },
          body,
          redirect: "follow",
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (resp.status === 429) {
          const retryAfter = Number(resp.headers?.get?.("retry-after") || 0);
          if (attempt < this.retries) {
            await sleep(Math.max(retryAfter * 1000, 1000 * 2 ** attempt));
            continue;
          }
          throw new RateLimitError(service, `${service} returned HTTP 429 after retries`);
        }

        if (resp.status >= 500 && resp.status < 600 && attempt < this.retries) {
          await sleep(800 * 2 ** attempt);
          continue;
        }

        if (resp.status === 404) {
          return null;
        }

        if (!resp.ok) {
          const text = await resp.text().catch(() => "");
          throw new Error(`${service} HTTP ${resp.status}: ${text.slice(0, 200)}`);
        }

        let payload;
        if (responseType === "buffer") {
          payload = Buffer.from(await resp.arrayBuffer());
        } else if (responseType === "text") {
          payload = await resp.text();
        } else {
          payload = await resp.json();
        }

        if (method === "GET" && responseType === "json" && !skipCache) {
          await this._writeCache(service, cacheKey, payload);
        }
        return payload;
      } catch (err) {
        clearTimeout(timer);
        lastErr = err;
        if (err instanceof RateLimitError) throw err;
        if (attempt < this.retries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
      }
    }
    throw lastErr || new Error(`${service} request failed: ${url}`);
  }
}
