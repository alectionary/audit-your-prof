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
import { TwitterSource } from "./sources/twitter.mjs";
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
    twitter: new TwitterSource(http),
  };
}

export async function inspectTweetSeed(tweetInput, { sources } = {}) {
  const src = sources || createSources();
  if (!src.twitter) {
    throw new Error("Twitter source is not available.");
  }
  return src.twitter.resolveTweetPapers(tweetInput);
}

export async function initFromPaperSeed(
  projectDir,
  paperInput,
  { sources, selectedPaper = null } = {},
) {
  await ensureProjectDirs(projectDir);
  const src = sources || createSources({ projectDir });
  const res = await resolvePaperSeed(paperInput, src, { selectedPaper });
  const seedWorks = res.seedWorks?.length ? res.seedWorks : [res.seedWork];
  const primary = seedWorks[0];
  const additionalSeeds = seedWorks.slice(1).map((w) => ({
    doi: w.doi,
    aliasDois: w.aliasDois || [],
    openalexId: w.openalexId,
    title: w.title,
    year: w.year,
    venue: w.venue,
    oaPdfUrl: w.oaPdfUrl,
    foundIn: w.seedFoundIn || "tweet",
  }));

  const isTweet = res.mode === "tweet" && res.tweet;
  const title = isTweet
    ? seedWorks.length > 1
      ? `Tweet @${res.tweet.authorHandle || res.tweet.id} (${seedWorks.length} papers)`
      : `${primary.title || `Paper ${primary.doi}`} (via @${res.tweet.authorHandle || "tweet"})`
    : primary.title || `Paper ${primary.doi}`;

  const manifest = createEmptyManifest({
    title,
    mode: res.mode || "paper",
    query: {
      input: paperInput,
      ...(selectedPaper ? { selectedPaper } : {}),
    },
    seed: {
      doi: primary.doi,
      aliasDois: primary.aliasDois || [],
      openalexId: primary.openalexId,
      title: primary.title,
      year: primary.year,
      venue: primary.venue,
      oaPdfUrl: primary.oaPdfUrl,
      ...(additionalSeeds.length > 0 ? { additionalSeeds } : {}),
      ...(isTweet
        ? {
            tweet: {
              id: res.tweet.id,
              url: res.tweet.url,
              provider: res.tweet.provider || "",
              authorName: res.tweet.authorName || "",
              authorHandle: res.tweet.authorHandle || "",
              createdAt: res.tweet.createdAt || "",
              text: res.tweet.text || "",
              quotedTweetUrl: res.tweet.quotedTweet?.url || "",
              quotedTweetHandle: res.tweet.quotedTweet?.authorHandle || "",
              discoveredPapers: (res.discoveredPapers || []).map((p) => ({
                type: p.type,
                id: p.id,
                doi: p.doi || "",
                foundIn: p.foundIn || "tweet",
                sourceUrl: p.sourceUrl || "",
              })),
              unresolvedUrls: res.unresolvedUrls || [],
              mediaUrls: res.mediaUrls || [],
            },
          }
        : {}),
    },
  });

  manifest.candidateAuthors = res.candidateAuthors;
  manifest.confirmedAuthors = res.candidateAuthors.filter((a) => a.confirmed);
  manifest.works = seedWorks.map((w) => {
    const workAuthors = (w.authorships || [])
      .map((a) => a.rawAuthorName || a.displayName)
      .filter(Boolean);
    return normalizePaperEntry(
      {
        ...w,
        tier: "seed",
        matchedAuthors: workAuthors.length ? workAuthors : res.candidateAuthors.map((a) => a.name),
        disambiguationReason: isTweet
          ? `Seed paper extracted from tweet ${res.tweet.url}${w.seedFoundIn && w.seedFoundIn !== "tweet" ? ` (${w.seedFoundIn})` : ""}`
          : "Seed paper supplied by user",
      },
      "seed",
    );
  });

  await saveManifest(projectDir, manifest);
  return { manifest, resolution: res };
}

export async function initFromTweetSeed(projectDir, tweetInput, options = {}) {
  return initFromPaperSeed(projectDir, tweetInput, options);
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
  const seedDois = [
    manifest.seed?.doi,
    ...(manifest.seed?.aliasDois || []),
    ...(manifest.seed?.additionalSeeds || []).flatMap((s) => [s.doi, ...(s.aliasDois || [])]),
  ].filter(Boolean);
  const out = await spiderTier1Corpus(manifest.confirmedAuthors, {
    ...src,
    seedDoi: manifest.seed?.doi || "",
    seedDois,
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

export function isAutoSubmitEnabled(settings) {
  const envDisabled =
    process.env.AUDIT_YOUR_PROF_AUTO_SUBMIT === "0" || process.env.PUBBUG_AUTO_SUBMIT === "0";
  return settings?.autoSubmitToPubBug !== undefined ? Boolean(settings.autoSubmitToPubBug) : !envDisabled;
}

export async function maybeAutoSubmitToPubBug(projectDir, paper, { sources, settingsPath, endpoint } = {}) {
  if (!paper || paper.reviewStatus !== "verified_discrepancy") return null;
  const settings = await loadSettings(settingsPath).catch(() => ({}));
  if (!isAutoSubmitEnabled(settings)) return null;
  return submitVerifiedPaperToPubBug(projectDir, paper.id, { sources, settingsPath, endpoint });
}
