import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { assertSafePublicUrl, normalizeDoi, sha256Buffer } from "../rate-limit.mjs";

const execFileAsync = promisify(execFile);
const PDF_MAGIC = Buffer.from("%PDF-", "ascii");
const MAX_PDF_BYTES = 40 * 1024 * 1024;

export function safeDoiFilename(doi) {
  const norm = normalizeDoi(doi) || "paper";
  return norm.replace(/[^a-z0-9._-]+/gi, "_").slice(0, 120);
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
    // Fallback: read printable ASCII fragments from text/markdown or small uncompressed PDFs
    try {
      const buf = await readFile(abs);
      if (!buf.subarray(0, 5).equals(PDF_MAGIC)) {
        return buf.toString("utf8").slice(0, 4000);
      }
      return "";
    } catch {
      return "";
    }
  }
}

export async function fetchOpenAccessPdf(
  url,
  { destDir, doi = "", httpClient, maxBytes = MAX_PDF_BYTES } = {},
) {
  assertSafePublicUrl(url);
  await mkdir(destDir, { recursive: true });
  const baseName = safeDoiFilename(doi || url);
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
        isPdf: existing.subarray(0, 5).equals(PDF_MAGIC),
      };
    }
  }

  const buf = await httpClient.request("pdf", url, {
    responseType: "buffer",
    skipCache: true,
    headers: { Accept: "application/pdf,application/octet-stream;q=0.9,*/*;q=0.5" },
  });

  if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) {
    throw new Error(`Empty response downloading PDF from ${url}`);
  }
  if (buf.length > maxBytes) {
    throw new Error(`PDF exceeds max allowed size (${maxBytes} bytes)`);
  }
  if (!buf.subarray(0, 5).equals(PDF_MAGIC)) {
    throw new Error(`URL did not return a PDF file (likely an HTML paywall or landing page): ${url}`);
  }

  await writeFile(outPath, buf);
  return {
    path: outPath,
    bytes: buf.length,
    sha256: sha256Buffer(buf),
    cached: false,
    isPdf: true,
  };
}
