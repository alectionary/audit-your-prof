import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  MANIFEST_FILENAME,
  STATE_DIRNAME,
  VALID_REVIEW_STATUSES,
} from "./constants.mjs";
import { normalizeDoi } from "./rate-limit.mjs";

export function createEmptyManifest({
  title = "Untitled Lab Audit",
  mode = "author",
  query = {},
  seed = null,
} = {}) {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
    title,
    mode,
    query,
    seed,
    candidateAuthors: [],
    confirmedAuthors: [],
    recurringCoauthors: [],
    works: [],
    excludedHomonyms: [],
    clearinghouse: {
      status: "not_run",
      screenedCount: 0,
      matchedCount: 0,
      checkedAt: null,
      disclaimer: "Absence of a clearinghouse record is NOT a clean bill of health.",
    },
    notes: "",
  };
}

export function normalizePaperEntry(work, tier = "tier1") {
  const doi = normalizeDoi(work.doi || "");
  return {
    id: doi || work.openalexId || `paper-${Math.random().toString(36).slice(2, 10)}`,
    doi,
    doiPrefix: work.doiPrefix || (doi.includes("/") ? doi.slice(0, doi.indexOf("/")) : ""),
    aliasDois: Array.isArray(work.aliasDois) ? work.aliasDois : [],
    openalexId: work.openalexId || "",
    tier: work.tier || tier,
    title: work.title || "(Untitled work)",
    year: work.year ?? null,
    type: work.type || "",
    venue: work.venue || "",
    publisher: work.publisher || "",
    isOa: Boolean(work.isOa || work.oaPdfUrl),
    oaStatus: work.oaStatus || "",
    oaPdfUrl: work.oaPdfUrl || "",
    hasOpenAlexPdf: Boolean(work.hasOpenAlexPdf),
    landingPageUrl: work.landingPageUrl || (doi ? `https://doi.org/${doi}` : ""),
    citedByCount: Number(work.citedByCount || 0),
    isRetracted: Boolean(work.isRetracted),
    hasCorrection: Boolean(work.hasCorrection),
    retractionNote: work.retractionNote || "",
    matchedAuthors: Array.isArray(work.matchedAuthors) ? work.matchedAuthors : [],
    identitySignals: Array.isArray(work.identitySignals) ? work.identitySignals : [],
    disambiguationReason: work.disambiguationReason || "",
    authorships: Array.isArray(work.authorships) ? work.authorships : [],
    clearinghouseMatch: work.clearinghouseMatch || null,
    localPdfPath: work.localPdfPath || "",
    pdfSha256: work.pdfSha256 || "",
    pdfFetchError: work.pdfFetchError || "",
    pageCount: work.pageCount ?? null,
    isQuantitative: work.isQuantitative ?? null,
    reviewStatus: VALID_REVIEW_STATUSES.includes(work.reviewStatus) ? work.reviewStatus : "unaudited",
    reviewNote: work.reviewNote || "",
    scanSummary: work.scanSummary || null,
    findings: Array.isArray(work.findings) ? work.findings : [],
    preflight: work.preflight || null,
    publishedUrl: work.publishedUrl || "",
  };
}

export async function ensureProjectDirs(projectDir) {
  const root = resolve(projectDir);
  const state = join(root, STATE_DIRNAME);
  await mkdir(join(state, "cache"), { recursive: true });
  await mkdir(join(state, "pdfs"), { recursive: true });
  await mkdir(join(state, "pages"), { recursive: true });
  await mkdir(join(state, "scans"), { recursive: true });
  return { root, state };
}

export async function loadManifest(projectDir) {
  const root = resolve(projectDir);
  const manifestPath = join(root, MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    throw new Error(`No ${MANIFEST_FILENAME} found in ${root}`);
  }
  const raw = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(raw);
  return { manifest, manifestPath, root };
}

export async function saveManifest(projectDir, manifest) {
  const { root } = await ensureProjectDirs(projectDir);
  const manifestPath = join(root, MANIFEST_FILENAME);
  manifest.updatedAt = new Date().toISOString();
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return manifestPath;
}

export function upsertWorks(manifest, incomingWorks, defaultTier = "tier1") {
  const byId = new Map((manifest.works || []).map((w) => [w.doi || w.id, w]));
  let added = 0;
  for (const w of incomingWorks || []) {
    const entry = normalizePaperEntry(w, w.tier || defaultTier);
    const key = entry.doi || entry.id;
    if (byId.has(key)) {
      const existing = byId.get(key);
      // Preserve local review/scan state while refreshing metadata
      byId.set(key, {
        ...entry,
        tier: existing.tier === "seed" ? "seed" : entry.tier,
        type: entry.type || existing.type || "",
        oaStatus: entry.oaStatus || existing.oaStatus || "",
        hasOpenAlexPdf: Boolean(existing.hasOpenAlexPdf || entry.hasOpenAlexPdf),
        localPdfPath: existing.localPdfPath || entry.localPdfPath,
        pdfSha256: existing.pdfSha256 || entry.pdfSha256,
        pdfFetchError: existing.localPdfPath || entry.localPdfPath ? "" : (existing.pdfFetchError || entry.pdfFetchError || ""),
        pageCount: existing.pageCount ?? entry.pageCount,
        isQuantitative: existing.isQuantitative ?? entry.isQuantitative,
        reviewStatus: existing.reviewStatus !== "unaudited" ? existing.reviewStatus : entry.reviewStatus,
        reviewNote: existing.reviewNote || entry.reviewNote,
        scanSummary: existing.scanSummary || entry.scanSummary,
        findings: existing.findings?.length ? existing.findings : entry.findings,
        preflight: existing.preflight || entry.preflight,
        clearinghouseMatch: existing.clearinghouseMatch || entry.clearinghouseMatch,
        publishedUrl: existing.publishedUrl || entry.publishedUrl,
      });
    } else {
      byId.set(key, entry);
      added += 1;
    }
  }
  manifest.works = [...byId.values()].sort((a, b) => {
    const tierRank = { seed: 0, tier1: 1, tier2: 2, needs_verification: 3 };
    return (tierRank[a.tier] ?? 9) - (tierRank[b.tier] ?? 9) || (b.year || 0) - (a.year || 0);
  });
  return { added, total: manifest.works.length };
}

export function excludeWorkAsHomonym(manifest, workIdOrDoi, reason) {
  const norm = normalizeDoi(workIdOrDoi);
  const idx = (manifest.works || []).findIndex((w) => w.id === workIdOrDoi || (norm && w.doi === norm));
  if (idx < 0) return false;
  const [removed] = manifest.works.splice(idx, 1);
  manifest.excludedHomonyms = manifest.excludedHomonyms || [];
  manifest.excludedHomonyms.push({
    doi: removed.doi,
    openalexId: removed.openalexId,
    title: removed.title,
    year: removed.year,
    authorName: (removed.matchedAuthors || []).join(", "),
    reason: reason || "Manually excluded as homonym by reviewer",
    excludedAt: new Date().toISOString(),
  });
  return true;
}
