import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { assertSafePublicUrl, normalizeDoi, sha256Buffer, shortOpenAlexId } from "../rate-limit.mjs";

const execFileAsync = promisify(execFile);
const PDF_MAGIC = Buffer.from("%PDF-", "ascii");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PDF_BYTES = 40 * 1024 * 1024;
const EUROPE_PMC_SEARCH = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";
const OPENALEX_API_WORKS = "https://api.openalex.org/works";
const OPENALEX_CONTENT_WORKS = "https://content.openalex.org/works";

function stripApiKeyFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    u.searchParams.delete("api_key");
    return u.toString();
  } catch {
    return String(rawUrl || "").replace(/([?&])api_key=[^&]+(&?)/gi, "$1").replace(/[?&]$/, "");
  }
}

const MAC_PDFKIT_RENDER_SWIFT = `import Foundation
import PDFKit
import AppKit

let args = CommandLine.arguments
guard args.count >= 4, let pageNum = Int(args[2]), pageNum >= 1 else {
  fputs("INVALID_ARGS\\n", stderr)
  exit(2)
}
let pdfUrl = URL(fileURLWithPath: args[1])
let outUrl = URL(fileURLWithPath: args[3])
guard let doc = PDFDocument(url: pdfUrl) else {
  fputs("INVALID_PDF\\n", stderr)
  exit(4)
}
if pageNum > doc.pageCount {
  fputs("PAGE_OUT_OF_RANGE:\\(doc.pageCount)\\n", stderr)
  exit(3)
}
guard let page = doc.page(at: pageNum - 1) else {
  fputs("PAGE_OUT_OF_RANGE:\\(doc.pageCount)\\n", stderr)
  exit(3)
}
let bounds = page.bounds(for: .mediaBox)
let scale: CGFloat = 1.8
let width = max(1, Int(ceil(bounds.width * scale)))
let height = max(1, Int(ceil(bounds.height * scale)))
guard let rep = NSBitmapImageRep(
  bitmapDataPlanes: nil,
  pixelsWide: width,
  pixelsHigh: height,
  bitsPerSample: 8,
  samplesPerPixel: 4,
  hasAlpha: true,
  isPlanar: false,
  colorSpaceName: .deviceRGB,
  bytesPerRow: 0,
  bitsPerPixel: 0
) else { exit(5) }
NSGraphicsContext.saveGraphicsState()
if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
  NSGraphicsContext.current = ctx
  let cg = ctx.cgContext
  cg.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  cg.fill(CGRect(x: 0, y: 0, width: width, height: height))
  cg.scaleBy(x: scale, y: scale)
  cg.translateBy(x: -bounds.origin.x, y: -bounds.origin.y)
  page.draw(with: .mediaBox, to: cg)
  ctx.flushGraphics()
}
NSGraphicsContext.restoreGraphicsState()
guard let pngData = rep.representation(using: .png, properties: [:]) else { exit(6) }
try pngData.write(to: outUrl)
`;

function findExecutableOnPath(name, searchPath = process.env.PATH || "") {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of String(searchPath).split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, `${name}${ext}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function safeDoiFilename(doi) {
  const norm = normalizeDoi(doi) || "paper";
  return norm.replace(/[^a-z0-9._-]+/gi, "_").slice(0, 120);
}

export function isPdfBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 5 && buf.subarray(0, 5).equals(PDF_MAGIC);
}

/**
 * Query Europe PMC by DOI to locate an open-access PMCID PDF fallback URL
 * when the publisher's primary OA link fails or returns HTTP 403/Cloudflare.
 */
export async function resolveEuropePmcPdfUrl(doi, httpClient) {
  const norm = normalizeDoi(doi);
  if (!norm || !httpClient) return "";
  try {
    const url = new URL(EUROPE_PMC_SEARCH);
    url.searchParams.set("query", `DOI:"${norm}"`);
    url.searchParams.set("format", "json");
    url.searchParams.set("resultType", "core");
    const data = await httpClient.request("openalex", url.toString());
    const hit = data?.resultList?.result?.[0];
    if (!hit) return "";
    const fullTextUrls = hit.fullTextUrlList?.fullTextUrl || [];
    const pdfEntry = fullTextUrls.find(
      (u) => String(u.documentStyle || "").toLowerCase() === "pdf" && u.url,
    );
    if (pdfEntry?.url) return pdfEntry.url;
    if (hit.pmcid && hit.isOpenAccess === "Y") {
      return `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${encodeURIComponent(hit.pmcid)}&blobtype=pdf`;
    }
    return "";
  } catch {
    return "";
  }
}

export async function extractPageOnePreviewText(pdfPath) {
  const abs = resolve(pdfPath);
  if (!existsSync(abs)) return "";
  try {
    const { stdout } = await execFileAsync("pdftotext", ["-f", "1", "-l", "1", abs, "-"], {
      timeout: 15_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return String(stdout || "").slice(0, 4000);
  } catch {
    try {
      const buf = await readFile(abs);
      if (!isPdfBuffer(buf)) {
        return buf.toString("utf8").slice(0, 4000);
      }
      return "";
    } catch {
      return "";
    }
  }
}

export async function saveUploadedPdfBuffer(buf, { destDir, doi = "", filename = "uploaded.pdf", maxBytes = MAX_PDF_BYTES } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new Error("Uploaded file is empty.");
  }
  if (buf.length > maxBytes) {
    throw new Error(`Uploaded PDF exceeds maximum allowed size (${maxBytes} bytes).`);
  }
  if (!isPdfBuffer(buf)) {
    throw new Error("Uploaded file is not a valid PDF (missing %PDF- header).");
  }
  await mkdir(destDir, { recursive: true });
  const baseName = safeDoiFilename(doi || filename.replace(/\.pdf$/i, ""));
  const outPath = join(destDir, `${baseName}.pdf`);
  await writeFile(outPath, buf);
  return {
    path: outPath,
    bytes: buf.length,
    sha256: sha256Buffer(buf),
    cached: false,
    isPdf: true,
    source: "local_upload",
  };
}

/**
 * Resolve an OpenAlex Content API full-text PDF URL using an OpenAlex API key
 * (free tier provides $1/day at $0.01/PDF). Never exposes api_key in returned display URLs.
 */
export async function resolveOpenAlexContentPdfUrl({
  openalexId = "",
  doi = "",
  apiKey = "",
  httpClient = null,
} = {}) {
  const key = String(apiKey || process.env.OPENALEX_API_KEY || process.env.OPENALEXAPIKEY || "").trim();
  if (!key) return null;

  let workId = shortOpenAlexId(openalexId);
  if (workId && !/^W\d+$/i.test(workId)) workId = "";

  if (!workId && doi && httpClient) {
    const norm = normalizeDoi(doi);
    if (norm) {
      try {
        const lookupUrl = new URL(`${OPENALEX_API_WORKS}/${encodeURIComponent(`https://doi.org/${norm}`)}`);
        lookupUrl.searchParams.set("select", "id,has_content");
        lookupUrl.searchParams.set("api_key", key);
        const data = await httpClient.request("openalex", lookupUrl.toString());
        if (data?.has_content && data.has_content.pdf === false) {
          return null;
        }
        const resolved = shortOpenAlexId(data?.id || "");
        if (/^W\d+$/i.test(resolved)) workId = resolved;
      } catch {
        return null;
      }
    }
  }

  if (!workId) return null;
  const fetchUrl = new URL(`${OPENALEX_CONTENT_WORKS}/${encodeURIComponent(workId.toUpperCase())}.pdf`);
  fetchUrl.searchParams.set("api_key", key);
  return {
    fetchUrl: fetchUrl.toString(),
    publicUrl: `${OPENALEX_CONTENT_WORKS}/${encodeURIComponent(workId.toUpperCase())}.pdf`,
    openalexId: workId.toUpperCase(),
  };
}

export async function fetchOpenAccessPdf(
  url,
  {
    destDir,
    doi = "",
    openalexId = "",
    openalexApiKey = "",
    httpClient,
    maxBytes = MAX_PDF_BYTES,
    enableEuropePmcFallback = true,
    enableOpenAlexContentFallback = true,
  } = {},
) {
  await mkdir(destDir, { recursive: true });
  const baseName = safeDoiFilename(doi || openalexId || url);
  const outPath = join(destDir, `${baseName}.pdf`);

  if (existsSync(outPath)) {
    const st = await stat(outPath);
    if (st.size > 128) {
      const existing = await readFile(outPath);
      return {
        path: outPath,
        bytes: existing.length,
        sha256: sha256Buffer(existing),
        cached: true,
        isPdf: isPdfBuffer(existing),
        source: "cache",
      };
    }
  }

  const candidateUrls = [];
  if (url) candidateUrls.push({ url, source: "primary_oa" });

  let lastErr = null;
  for (const cand of candidateUrls) {
    try {
      assertSafePublicUrl(cand.url);
      const buf = await httpClient.request("pdf", cand.url, {
        responseType: "buffer",
        skipCache: true,
        headers: { Accept: "application/pdf,application/octet-stream;q=0.9,*/*;q=0.5" },
      });
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        throw new Error(`Empty response from ${stripApiKeyFromUrl(cand.url)}`);
      }
      if (buf.length > maxBytes) {
        throw new Error(`PDF exceeds max allowed size (${maxBytes} bytes)`);
      }
      if (!isPdfBuffer(buf)) {
        throw new Error(`URL did not return a PDF file (likely HTML/paywall): ${stripApiKeyFromUrl(cand.url)}`);
      }
      await writeFile(outPath, buf);
      return {
        path: outPath,
        bytes: buf.length,
        sha256: sha256Buffer(buf),
        cached: false,
        isPdf: true,
        source: cand.source,
      };
    } catch (err) {
      lastErr = err;
    }
  }

  // Fallback 1: query Europe PMC for an open-access PMCID PDF mirror (free, no key required)
  if (enableEuropePmcFallback && doi && httpClient) {
    try {
      const epmcUrl = await resolveEuropePmcPdfUrl(doi, httpClient);
      if (epmcUrl && epmcUrl !== url) {
        assertSafePublicUrl(epmcUrl);
        const buf = await httpClient.request("pdf", epmcUrl, {
          responseType: "buffer",
          skipCache: true,
          headers: { Accept: "application/pdf,application/octet-stream;q=0.9,*/*;q=0.5" },
        });
        if (isPdfBuffer(buf) && buf.length <= maxBytes) {
          await writeFile(outPath, buf);
          return {
            path: outPath,
            bytes: buf.length,
            sha256: sha256Buffer(buf),
            cached: false,
            isPdf: true,
            source: "europepmc_fallback",
            resolvedUrl: epmcUrl,
          };
        }
      }
    } catch (err) {
      lastErr = lastErr || err;
    }
  }

  // Fallback 2: authenticated OpenAlex Content API (recovers publisher-gated OA PDFs when OPENALEX_API_KEY is set)
  if (enableOpenAlexContentFallback && (openalexId || doi) && httpClient) {
    try {
      const oaResolved = await resolveOpenAlexContentPdfUrl({
        openalexId,
        doi,
        apiKey: openalexApiKey,
        httpClient,
      });
      if (oaResolved?.fetchUrl) {
        assertSafePublicUrl(oaResolved.fetchUrl);
        const buf = await httpClient.request("pdf", oaResolved.fetchUrl, {
          responseType: "buffer",
          skipCache: true,
          headers: { Accept: "application/pdf,application/octet-stream;q=0.9,*/*;q=0.5" },
        });
        if (isPdfBuffer(buf) && buf.length <= maxBytes) {
          await writeFile(outPath, buf);
          return {
            path: outPath,
            bytes: buf.length,
            sha256: sha256Buffer(buf),
            cached: false,
            isPdf: true,
            source: "openalex_content_fallback",
            resolvedUrl: oaResolved.publicUrl,
          };
        }
      }
    } catch (err) {
      const safeMsg = stripApiKeyFromUrl(String(err?.message || err));
      lastErr = lastErr || new Error(safeMsg);
    }
  }

  throw lastErr || new Error(`Could not download OA PDF for ${doi || openalexId || stripApiKeyFromUrl(url)}`);
}

/**
 * Render a single 1-based page of a local PDF to PNG for side-by-side visual verification.
 * Uses `pdftoppm` when available, or native macOS PDFKit via `swift` on Darwin.
 */
export async function renderPdfPageToPng(pdfPath, pageNum, { outDir } = {}) {
  const absPdf = resolve(pdfPath);
  const page = Math.max(1, Number(pageNum) || 1);
  if (!existsSync(absPdf)) {
    throw new Error(`PDF not found: ${absPdf}`);
  }
  await mkdir(outDir, { recursive: true });
  const key = sha256Buffer(Buffer.from(`${absPdf}:${page}`)).slice(0, 16);
  const outPng = join(outDir, `page-${key}-p${page}.png`);

  if (existsSync(outPng)) {
    const existing = await readFile(outPng);
    if (existing.length >= 8 && existing.subarray(0, 8).equals(PNG_MAGIC)) {
      return { path: outPng, buffer: existing, cached: true };
    }
  }

  const pdftoppm = findExecutableOnPath("pdftoppm");
  if (pdftoppm) {
    const prefix = join(outDir, `ppm-${key}`);
    await execFileAsync(pdftoppm, ["-png", "-r", "150", "-f", String(page), "-l", String(page), "-singlefile", absPdf, prefix], {
      timeout: 30_000,
    });
    const produced = `${prefix}.png`;
    if (existsSync(produced)) {
      const buf = await readFile(produced);
      await writeFile(outPng, buf);
      return { path: outPng, buffer: buf, cached: false };
    }
  }

  if (process.platform === "darwin") {
    const swift = findExecutableOnPath("swift");
    if (swift) {
      const scriptPath = join(outDir, "render_pdf_page.swift");
      if (!existsSync(scriptPath)) {
        await writeFile(scriptPath, MAC_PDFKIT_RENDER_SWIFT, "utf8");
      }
      await execFileAsync(swift, [scriptPath, absPdf, String(page), outPng], { timeout: 30_000 });
      if (existsSync(outPng)) {
        const buf = await readFile(outPng);
        if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC)) {
          return { path: outPng, buffer: buf, cached: false };
        }
      }
    }
  }

  throw new Error("Could not render PDF page image (install poppler/pdftoppm or run on macOS with Swift PDFKit).");
}
