import { join, resolve } from "node:path";
import { loadSettings } from "./ai-runner.mjs";
import { screenDoisAgainstPubBug } from "./clearinghouse.mjs";
import { DEFAULT_LIMITS, STATE_DIRNAME } from "./constants.mjs";
import { explainFindingForStudent } from "./explainer.mjs";
import { resolveAuthorSeed, resolvePaperSeed } from "./identity.mjs";
import {
  createEmptyManifest,
  ensureProjectDirs,
  loadManifest,
  normalizePaperEntry,
  saveManifest,
  upsertWorks,
} from "./manifest.mjs";
import { spiderTier1Corpus, spiderTier2LabNetwork } from "./network.mjs";
import { normalizePubBugFindings, PubBugAdapter } from "./pubbug-adapter.mjs";
import { submitPaperToPubBug } from "./pubbug-submit.mjs";
import { normalizeDoi, PoliteHttpClient } from "./rate-limit.mjs";
import { CrossRefSource } from "./sources/crossref.mjs";
import { OpenAlexSource } from "./sources/openalex.mjs";
import { OrcidSource } from "./sources/orcid.mjs";
import {
  extractPageOnePreviewText,
  fetchOpenAccessPdf,
  saveUploadedPdfBuffer,
} from "./sources/pdf-fetcher.mjs";
import { RorSource } from "./sources/ror.mjs";
import { ZenodoSource } from "./sources/zenodo.mjs";

export function createSources({ projectDir, fetchImpl, apiKey } = {}) {
  const cacheDir = projectDir ? join(resolve(projectDir), STATE_DIRNAME, "cache") : null;
  const http = new PoliteHttpClient({ cacheDir, fetchImpl });
  const effectiveOpenAlexKey =
    apiKey || process.env.OPENALEX_API_KEY || process.env.OPENALEXAPIKEY || "";
  return {
    http,
    openalex: new OpenAlexSource(http, { apiKey: effectiveOpenAlexKey }),
    crossref: new CrossRefSource(http),
    orcid: new OrcidSource(http),
    zenodo: new ZenodoSource(http),
    ror: new RorSource(http),
  };
}

export async function initFromPaperSeed(projectDir, paperInput, { sources } = {}) {
  await ensureProjectDirs(projectDir);
  const src = sources || createSources({ projectDir });
  const res = await resolvePaperSeed(paperInput, src);

  const manifest = createEmptyManifest({
    title: res.seedWork.title || `Paper ${res.seedWork.doi}`,
    mode: "paper",
    query: { input: paperInput },
    seed: {
      doi: res.seedWork.doi,
      aliasDois: res.seedWork.aliasDois || [],
      openalexId: res.seedWork.openalexId,
      title: res.seedWork.title,
      year: res.seedWork.year,
      venue: res.seedWork.venue,
      oaPdfUrl: res.seedWork.oaPdfUrl,
    },
  });

  manifest.candidateAuthors = res.candidateAuthors;
  manifest.confirmedAuthors = res.candidateAuthors.filter((a) => a.confirmed);
  manifest.works = [
    normalizePaperEntry(
      {
        ...res.seedWork,
        tier: "seed",
        matchedAuthors: res.candidateAuthors.map((a) => a.name),
        disambiguationReason: "Seed paper supplied by user",
      },
      "seed",
    ),
  ];

  await saveManifest(projectDir, manifest);
  return { manifest, resolution: res };
}

export async function initFromAuthorSeed(projectDir, { name, affiliation = "", orcid = "" }, { sources } = {}) {
  await ensureProjectDirs(projectDir);
  const src = sources || createSources({ projectDir });
  const res = await resolveAuthorSeed({ name, affiliation, orcid }, src);

  const title = affiliation ? `${name} · ${affiliation}` : name || `ORCID ${orcid}`;
  const manifest = createEmptyManifest({
    title,
    mode: "author",
    query: { name, affiliation, orcid },
    seed: null,
  });

  manifest.candidateAuthors = res.candidateAuthors;
  manifest.resolvedInstitutions = res.resolvedInstitutions;
  manifest.rorInstitutions = res.rorInstitutions;
  manifest.confirmedAuthors = [];

  await saveManifest(projectDir, manifest);
  return { manifest, resolution: res };
}

export async function confirmSeedAuthors(projectDir, selectedAuthorIds) {
  const { manifest } = await loadManifest(projectDir);
  const idSet = new Set(selectedAuthorIds || []);
  for (const cand of manifest.candidateAuthors || []) {
    cand.confirmed = idSet.has(cand.id);
  }
  manifest.confirmedAuthors = (manifest.candidateAuthors || []).filter((c) => c.confirmed);
  await saveManifest(projectDir, manifest);
  return manifest;
}

export async function expandTier1(projectDir, { sources, maxWorks = DEFAULT_LIMITS.tier1MaxWorks } = {}) {
  const { manifest } = await loadManifest(projectDir);
  if (!manifest.confirmedAuthors?.length) {
    throw new Error("Confirm at least one researcher profile before spidering their papers.");
  }
  const src = sources || createSources({ projectDir });
  const out = await spiderTier1Corpus(manifest.confirmedAuthors, {
    ...src,
    seedDoi: manifest.seed?.doi || "",
    maxWorks,
  });

  upsertWorks(manifest, out.tier1, "tier1");
  upsertWorks(manifest, out.needsVerification, "needs_verification");
  manifest.recurringCoauthors = out.recurringCoauthors;

  const existingExcl = new Set((manifest.excludedHomonyms || []).map((h) => h.doi || h.openalexId || h.title));
  for (const h of out.excludedHomonyms) {
    const key = h.doi || h.openalexId || h.title;
    if (!existingExcl.has(key)) {
      manifest.excludedHomonyms.push(h);
      existingExcl.add(key);
    }
  }

  await saveManifest(projectDir, manifest);
  return {
    manifest,
    stats: {
      tier1Added: out.tier1.length,
      needsVerification: out.needsVerification.length,
      excludedHomonyms: out.excludedHomonyms.length,
      recurringCoauthors: out.recurringCoauthors.length,
    },
  };
}

export async function expandTier2(
  projectDir,
  {
    coauthorIds = null,
    topK = DEFAULT_LIMITS.tier2TopCoauthors,
    maxWorksPerCoauthor = DEFAULT_LIMITS.tier2MaxWorksPerCoauthor,
    sources,
  } = {},
) {
  const { manifest } = await loadManifest(projectDir);
  const allCo = manifest.recurringCoauthors || [];
  const chosen =
    Array.isArray(coauthorIds) && coauthorIds.length > 0
      ? allCo.filter((c) => coauthorIds.includes(c.id) || coauthorIds.includes(c.openalexId))
      : allCo.slice(0, topK);

  const src = sources || createSources({ projectDir });
  const existingDois = new Set((manifest.works || []).map((w) => w.doi).filter(Boolean));
  const out = await spiderTier2LabNetwork(chosen, {
    openalex: src.openalex,
    existingDois,
    topK: chosen.length || topK,
    maxWorksPerCoauthor,
  });

  upsertWorks(manifest, out.tier2, "tier2");
  upsertWorks(manifest, out.needsVerification, "needs_verification");
  const existingExcl = new Set((manifest.excludedHomonyms || []).map((h) => h.doi || h.openalexId || h.title));
  for (const h of out.excludedHomonyms) {
    const key = h.doi || h.openalexId || h.title;
    if (!existingExcl.has(key)) {
      manifest.excludedHomonyms.push(h);
      existingExcl.add(key);
    }
  }

  await saveManifest(projectDir, manifest);
  return {
    manifest,
    stats: {
      tier2Added: out.tier2.length,
      needsVerification: out.needsVerification.length,
      excludedHomonyms: out.excludedHomonyms.length,
    },
  };
}

export async function runClearinghouseScreen(projectDir, { sources, endpoint } = {}) {
  const { manifest } = await loadManifest(projectDir);
  const src = sources || createSources({ projectDir });
  const dois = (manifest.works || [])
    .flatMap((w) => [w.doi, ...(w.aliasDois || [])])
    .filter(Boolean);

  const res = await screenDoisAgainstPubBug(dois, { httpClient: src.http, endpoint });
  manifest.clearinghouse = {
    status: res.status,
    screenedCount: res.screenedCount,
    matchedCount: res.matchedCount,
    checkedAt: res.checkedAt || new Date().toISOString(),
    error: res.error || null,
    disclaimer: res.disclaimer,
  };

  for (const w of manifest.works || []) {
    const m =
      (w.doi && res.matches[normalizeDoi(w.doi)]) ||
      (w.aliasDois || []).map((a) => res.matches[normalizeDoi(a)]).find(Boolean) ||
      null;
    if (m) w.clearinghouseMatch = m;
  }

  await saveManifest(projectDir, manifest);
  return { manifest, clearinghouse: res };
}

export async function fetchOpenAccessPdfs(
  projectDir,
  {
    limit = DEFAULT_LIMITS.defaultPdfFetchLimit,
    tiers = ["seed", "tier1", "tier2"],
    sources,
    openalexApiKey = "",
    settingsPath,
  } = {},
) {
  const { manifest, root } = await loadManifest(projectDir);
  const settings = await loadSettings(settingsPath).catch(() => ({}));
  const effectiveOpenAlexKey =
    openalexApiKey ||
    process.env.OPENALEX_API_KEY ||
    process.env.OPENALEXAPIKEY ||
    settings?.openalexApiKey ||
    "";
  const src = sources || createSources({ projectDir, apiKey: effectiveOpenAlexKey });
  const pdfDir = join(root, STATE_DIRNAME, "pdfs");
  const candidates = (manifest.works || [])
    .filter((w) => tiers.includes(w.tier) && !w.localPdfPath && (w.oaPdfUrl || w.doi || w.openalexId))
    .slice(0, limit);

  const fetched = [];
  const errors = [];
  for (const w of candidates) {
    try {
      const res = await fetchOpenAccessPdf(w.oaPdfUrl, {
        destDir: pdfDir,
        doi: w.doi || w.id,
        openalexId: w.openalexId || "",
        openalexApiKey: effectiveOpenAlexKey,
        httpClient: src.http,
        enableEuropePmcFallback: true,
        enableOpenAlexContentFallback: true,
      });
      w.localPdfPath = res.path;
      w.pdfSha256 = res.sha256;
      w.pdfFetchError = "";
      w.isOa = true;
      if (res.resolvedUrl && !w.oaPdfUrl) w.oaPdfUrl = res.resolvedUrl;
      fetched.push({ id: w.id, doi: w.doi, path: res.path, bytes: res.bytes, source: res.source });
    } catch (err) {
      const msg = String(err?.message || err);
      w.pdfFetchError = msg;
      errors.push({ id: w.id, doi: w.doi, url: w.oaPdfUrl, error: msg });
    }
  }

  await saveManifest(projectDir, manifest);
  return { manifest, fetched, errors };
}

export async function attachLocalPdfToPaper(projectDir, paperIdOrDoi, pdfBuffer, filename = "paper.pdf") {
  const { manifest, root } = await loadManifest(projectDir);
  const norm = normalizeDoi(paperIdOrDoi);
  const paper = (manifest.works || []).find((w) => w.id === paperIdOrDoi || (norm && w.doi === norm));
  if (!paper) {
    throw new Error(`Paper not found in manifest: ${paperIdOrDoi}`);
  }
  const pdfDir = join(root, STATE_DIRNAME, "pdfs");
  const saved = await saveUploadedPdfBuffer(pdfBuffer, { destDir: pdfDir, doi: paper.doi || paper.id, filename });
  paper.localPdfPath = saved.path;
  paper.pdfSha256 = saved.sha256;
  paper.page1Preview = await extractPageOnePreviewText(saved.path).catch(() => "");
  await saveManifest(projectDir, manifest);
  return { paper, saved, manifest };
}

export async function scanPaperWithPubBug(projectDir, paperIdOrDoi, { adapter, pubbugBin = "auto" } = {}) {
  const { manifest } = await loadManifest(projectDir);
  const norm = normalizeDoi(paperIdOrDoi);
  const paper = (manifest.works || []).find((w) => w.id === paperIdOrDoi || (norm && w.doi === norm));
  if (!paper) {
    throw new Error(`Paper not found in manifest: ${paperIdOrDoi}`);
  }
  if (!paper.localPdfPath) {
    throw new Error(`No local PDF downloaded yet for "${paper.title}". Fetch OA PDF first or drop a local PDF.`);
  }

  const pubbug = adapter || new PubBugAdapter({ pubbugBin });
  const verifyRes = await pubbug.verifyFile(paper.localPdfPath);
  const rawFindings = normalizePubBugFindings(verifyRes.report);
  const explained = rawFindings.map(explainFindingForStudent);

  let preflight = null;
  try {
    const pf = await pubbug.preflightFile(paper.localPdfPath);
    preflight = pf.preflight;
  } catch {
    // preflight optional on older PubBug builds
  }

  paper.findings = explained;
  paper.preflight = preflight;
  paper.scanSummary = {
    scannedAt: new Date().toISOString(),
    totalFlags: explained.length,
    exitCode: verifyRes.exitCode,
  };
  if (paper.reviewStatus === "unaudited") {
    paper.reviewStatus = explained.length > 0 ? "flagged_unverified" : "clean";
  }

  if (!paper.page1Preview) {
    paper.page1Preview = await extractPageOnePreviewText(paper.localPdfPath).catch(() => "");
  }

  await saveManifest(projectDir, manifest);
  return { paper, findingsCount: explained.length };
}

/**
 * Batch-scan all papers that have a local PDF downloaded/attached.
 */
export async function scanAllDownloadedPapers(projectDir, { adapter, pubbugBin = "auto", onlyUnscanned = false } = {}) {
  const { manifest } = await loadManifest(projectDir);
  const pubbug = adapter || new PubBugAdapter({ pubbugBin });
  const targets = (manifest.works || []).filter(
    (w) => w.localPdfPath && (!onlyUnscanned || !w.scanSummary),
  );

  const results = [];
  const errors = [];
  for (const w of targets) {
    try {
      const out = await scanPaperWithPubBug(projectDir, w.id, { adapter: pubbug });
      results.push({ id: w.id, doi: w.doi, title: w.title, findingsCount: out.findingsCount });
    } catch (err) {
      errors.push({ id: w.id, doi: w.doi, error: String(err?.message || err) });
    }
  }
  const latest = await loadManifest(projectDir);
  return { manifest: latest.manifest, scanned: results, errors };
}

/**
 * Submit one verified paper (or all verified_discrepancy papers) to PubBug.
 */
export async function submitVerifiedPaperToPubBug(
  projectDir,
  paperIdOrDoi,
  { sources, apiKey = "", endpoint, allowDuplicate = false, settingsPath } = {},
) {
  const { manifest } = await loadManifest(projectDir);
  const norm = normalizeDoi(paperIdOrDoi);
  const paper = (manifest.works || []).find((w) => w.id === paperIdOrDoi || (norm && w.doi === norm));
  if (!paper) {
    throw new Error(`Paper not found: ${paperIdOrDoi}`);
  }
  const src = sources || createSources({ projectDir });
  const res = await submitPaperToPubBug(paper, {
    httpClient: src.http,
    apiKey,
    endpoint,
    allowDuplicate,
    settingsPath,
  });
  await saveManifest(projectDir, manifest);
  return { result: res, paper, manifest };
}

export async function submitAllVerifiedToPubBug(
  projectDir,
  { sources, apiKey = "", endpoint, allowDuplicate = false, settingsPath } = {},
) {
  const { manifest } = await loadManifest(projectDir);
  const src = sources || createSources({ projectDir });
  const targets = (manifest.works || []).filter((w) => w.reviewStatus === "verified_discrepancy");
  const outcomes = [];
  for (const paper of targets) {
    const res = await submitPaperToPubBug(paper, {
      httpClient: src.http,
      apiKey,
      endpoint,
      allowDuplicate,
      settingsPath,
    });
    outcomes.push({ id: paper.id, doi: paper.doi, ...res });
  }
  await saveManifest(projectDir, manifest);
  return { manifest, outcomes };
}

export async function maybeAutoSubmitToPubBug(projectDir, paper, { sources, settingsPath, endpoint } = {}) {
  if (!paper || paper.reviewStatus !== "verified_discrepancy") return null;
  const settings = await loadSettings(settingsPath).catch(() => ({}));
  const envAuto = process.env.AUDIT_YOUR_PROF_AUTO_SUBMIT === "1" || process.env.PUBBUG_AUTO_SUBMIT === "1";
  const enabled = settings?.autoSubmitToPubBug !== undefined ? Boolean(settings.autoSubmitToPubBug) : envAuto;
  if (!enabled) return null;
  return submitVerifiedPaperToPubBug(projectDir, paper.id, { sources, settingsPath, endpoint });
}
