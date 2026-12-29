import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function resolvePubBugInvocation(
  configuredBin = "auto",
  { env = process.env, parentDir = resolve(PACKAGE_ROOT, ".."), cwd = process.cwd() } = {},
) {
  const candidates = [];
  if (configuredBin && configuredBin !== "auto") {
    candidates.push(configuredBin);
  }
  if (env?.PUBBUG_BIN) {
    candidates.push(env.PUBBUG_BIN);
  }

  candidates.push(
    join(parentDir, "pubbug", "bin", "pubbug.mjs"),
    join(parentDir, "dnncha-pubbug", "bin", "pubbug.mjs"),
    join(cwd, "..", "pubbug", "bin", "pubbug.mjs"),
    join(cwd, "..", "dnncha-pubbug", "bin", "pubbug.mjs"),
    join(parentDir, "alectionary-pubbug-fork-main", "bin", "pubbug.mjs"),
    join(parentDir, "alectionary-pubbug", "bin", "pubbug.mjs"),
  );

  for (const candidate of candidates) {
    const resolved = resolve(candidate);
    if (existsSync(resolved)) {
      if (resolved.endsWith(".mjs") || resolved.endsWith(".js")) {
        return {
          command: process.execPath,
          baseArgs: [resolved],
          resolvedPath: resolved,
          rootDir: resolve(dirname(resolved), ".."),
        };
      }
      return {
        command: resolved,
        baseArgs: [],
        resolvedPath: resolved,
        rootDir: dirname(resolved),
      };
    }
  }

  return {
    command: "pubbug",
    baseArgs: [],
    resolvedPath: "pubbug",
    rootDir: null,
  };
}

function buildOfflineEnv() {
  // Local deterministic scans never send local files or drafts to remote servers.
  const env = { ...process.env };
  delete env.PUBBUG_API_URL;
  delete env.PAPERCVE_API_URL;
  env.PUBBUG_OFFLINE_ONLY = "1";
  return env;
}

export class PubBugAdapter {
  constructor(options = {}) {
    this.invocation = resolvePubBugInvocation(options.pubbugBin || "auto");
    this.timeoutMs = options.timeoutMs || 180_000;
    this._engineInfo = null;
  }

  async runCli(args, { allowExitCodes = [0] } = {}) {
    const fullArgs = [...this.invocation.baseArgs, ...args];
    try {
      const { stdout, stderr } = await execFileAsync(this.invocation.command, fullArgs, {
        env: buildOfflineEnv(),
        timeout: this.timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
      });
      return { exitCode: 0, stdout, stderr };
    } catch (error) {
      const exitCode = typeof error?.code === "number" ? error.code : 1;
      const stdout = typeof error?.stdout === "string" ? error.stdout : "";
      const stderr = typeof error?.stderr === "string" ? error.stderr : String(error?.message || error);
      if (allowExitCodes.includes(exitCode)) {
        return { exitCode, stdout, stderr };
      }
      const err = new Error(
        `PubBug CLI failed (exit ${exitCode}) for "${args.join(" ")}": ${stderr.trim() || stdout.slice(0, 200)}`,
      );
      err.exitCode = exitCode;
      err.stdout = stdout;
      err.stderr = stderr;
      throw err;
    }
  }

  async getEngineInfo() {
    if (this._engineInfo) return this._engineInfo;
    try {
      const res = await this.runCli(["version", "--json"]);
      const parsed = JSON.parse(res.stdout);
      this._engineInfo = { ...parsed, available: true, resolvedPath: this.invocation.resolvedPath };
      return this._engineInfo;
    } catch {
      this._engineInfo = {
        name: "pubbug",
        pubbugVersion: "unavailable",
        available: false,
        capabilities: [],
        resolvedPath: this.invocation.resolvedPath,
      };
      return this._engineInfo;
    }
  }

  async verifyFile(targetPath) {
    const res = await this.runCli(["verify", resolve(targetPath), "--ci"], { allowExitCodes: [0, 1, 2] });
    const raw = res.stdout.trim();
    const jsonStart = raw.indexOf("{");
    if (jsonStart >= 0) {
      return {
        exitCode: res.exitCode,
        report: JSON.parse(raw.slice(jsonStart)),
        stderr: res.stderr,
      };
    }
    throw new Error(`PubBug verify produced non-JSON output: ${res.stderr || raw.slice(0, 200)}`);
  }

  async preflightFile(targetPath) {
    const res = await this.runCli(["preflight", resolve(targetPath), "--ci"], { allowExitCodes: [0, 1, 2] });
    const raw = res.stdout.trim();
    const jsonStart = raw.indexOf("{");
    if (jsonStart >= 0) {
      return {
        exitCode: res.exitCode,
        preflight: JSON.parse(raw.slice(jsonStart)),
        stderr: res.stderr,
      };
    }
    return {
      exitCode: res.exitCode,
      preflight: { verdict: res.exitCode === 0 ? "PASS" : "WARN", raw: raw.slice(0, 400) },
      stderr: res.stderr,
    };
  }
}

/**
 * Flatten PubBug verify JSON output (`pubbug.preflight.v1` or per-detector audit payloads)
 * into a normalized list of deterministic findings.
 */
export function normalizePubBugFindings(report) {
  if (!report || typeof report !== "object") return [];
  const findings = [];
  const seen = new Set();

  const buckets = [
    ["statChecks", "statcheck"],
    ["grimChecks", "grim"],
    ["numberChecks", "numbers"],
    ["advancedChecks", "advanced"],
    ["logicChecks", "logic"],
    ["tableChecks", "tables"],
    ["phraseChecks", "phrases"],
    ["findings", "general"],
  ];

  // Inspect both the top-level report (e.g., pubbug.preflight.v1 `findings[]`)
  // and any per-file nested reports.
  const targets = [report, ...(Array.isArray(report.files) ? report.files : [])];
  for (const target of targets) {
    if (!target || typeof target !== "object") continue;
    const src = target.report || target.audit || target;
    for (const [key, fallbackDetector] of buckets) {
      const arr = src?.[key];
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        const detector = item.detector || item.kind || item.ruleId || fallbackDetector;
        const label = item.label || item.title || item.message || item.detail || `${detector} check`;
        const excerpt = String(item.excerpt || item.snippet || item.context || item.location || "").slice(0, 280);
        const dedupKey = `${detector}:${label}:${excerpt}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        findings.push({
          id: item.id || `${detector}-${findings.length + 1}`,
          detector,
          severity: String(item.severity || "MEDIUM").toUpperCase(),
          label,
          reported: item.reported || item.reportedValue || item.location || "",
          computed: item.computed || item.computedValue || "",
          excerpt,
          explanation: item.explanation || item.detail || "",
          page: item.page || null,
          proof: item.proof || null,
        });
      }
    }
  }
  return findings;
}
