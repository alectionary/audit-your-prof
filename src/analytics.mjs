/**
 * Cohort-level descriptive analytics (mirrors SPIDER-REPORT.md & COHORT-SUMMARY.html tables).
 * Strictly factual counts — never computes personal "grades" or misconduct scores.
 */

const BOOK_TYPES = new Set([
  "book",
  "book-chapter",
  "reference-entry",
  "monograph",
  "edited-book",
]);

const STUB_TYPES = new Set([
  "editorial",
  "book-review",
  "peer-review",
  "paratext",
  "erratum",
  "dataset",
  "supplementary-materials",
]);

const BOOK_DOI_RE =
  /978-|10\.4324\/|10\.4018\/|10\.1017\/(?:cbo|978)|10\.1108\/978|10\.1016\/b978|10\.1002\/978/i;
const STUB_DOI_RE = /^10\.1037\/[et]\d/i;
const STUB_VENUE_RE = /\b(?:psyctests|psycextra)\b/i;

const SEVERITY_RANK = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };

function highestVerifiedSeverity(work) {
  const verified = (work.findings || []).filter((f) => f.verified !== false);
  let best = "";
  let bestRank = 0;
  for (const f of verified) {
    const sev = String(f.severity || "").toUpperCase();
    const rank = SEVERITY_RANK[sev] || 0;
    if (rank > bestRank) {
      bestRank = rank;
      best = sev;
    }
  }
  return best || "MEDIUM";
}

function hasDecisionError(work) {
  const verified = (work.findings || []).filter((f) => f.verified !== false);
  return verified.some((f) => {
    const det = String(f.detector || "").toLowerCase();
    const sev = String(f.severity || "").toUpperCase();
    const text = `${f.label || ""} ${f.explanation || ""}`;
    if (f.isDecisionError === true) return true;
    if (/decision error|crosses\s*α|crosses\s*alpha/i.test(text)) return true;
    return det === "statcheck" && sev === "CRITICAL";
  });
}

export function classifyCoverageBucket(work) {
  const status = work.reviewStatus || "unaudited";
  if (status !== "unaudited" && status !== "needs_verification") {
    return "audited";
  }
  if (work.localPdfPath) {
    return "downloaded_unscanned";
  }

  const doi = String(work.doi || "").toLowerCase();
  const type = String(work.type || "").toLowerCase();
  const venue = String(work.venue || "");
  const isOa = Boolean(work.isOa || work.oaPdfUrl);

  if (STUB_DOI_RE.test(doi) || STUB_VENUE_RE.test(venue) || (STUB_TYPES.has(type) && !isOa)) {
    return "non_paper_stubs";
  }
  if (!isOa && (BOOK_TYPES.has(type) || BOOK_DOI_RE.test(doi))) {
    return "books_and_chapters";
  }
  if (isOa) {
    return work.pdfFetchError ? "oa_blocked_or_failed" : "oa_pending_fetch";
  }
  return "paywalled_closed_articles";
}

export function summarizeCoverageWaterfall(works) {
  const counts = {
    audited: 0,
    downloaded_unscanned: 0,
    oa_pending_fetch: 0,
    oa_blocked_or_failed: 0,
    paywalled_closed_articles: 0,
    books_and_chapters: 0,
    non_paper_stubs: 0,
  };
  for (const w of works || []) {
    const bucket = classifyCoverageBucket(w);
    counts[bucket] = (counts[bucket] || 0) + 1;
  }
  const totalAdmitted = (works || []).length;
  const actualArticlesTotal = Math.max(
    0,
    totalAdmitted - counts.books_and_chapters - counts.non_paper_stubs,
  );
  const pct = (n, denom) => (denom > 0 ? Number(((n / denom) * 100).toFixed(1)) : null);

  const rows = [
    {
      key: "books_and_chapters",
      label: "Books, chapters & reference entries (closed)",
      count: counts.books_and_chapters,
      pctOfTotal: pct(counts.books_and_chapters, totalAdmitted),
      note: "Handbook chapters, monographs, and encyclopedia entries without public OA PDFs",
    },
    {
      key: "non_paper_stubs",
      label: "Non-article metadata stubs & paratext",
      count: counts.non_paper_stubs,
      pctOfTotal: pct(counts.non_paper_stubs, totalAdmitted),
      note: "PsycTESTS/PsycEXTRA stubs, editorials, book reviews, and closed dataset entries",
    },
    {
      key: "paywalled_closed_articles",
      label: "Paywalled closed-access articles",
      count: counts.paywalled_closed_articles,
      pctOfTotal: pct(counts.paywalled_closed_articles, totalAdmitted),
      note: "Closed-access journal/conference articles with no public OA link (paywalls not bypassed)",
    },
    {
      key: "oa_blocked_or_failed",
      label: "OA-marked but blocked or unreachable",
      count: counts.oa_blocked_or_failed,
      pctOfTotal: pct(counts.oa_blocked_or_failed, totalAdmitted),
      note: "Marked OA upstream but returned publisher bot-gate/403 or dead URL",
    },
    {
      key: "oa_pending_fetch",
      label: "OA-marked, not yet fetched",
      count: counts.oa_pending_fetch,
      pctOfTotal: pct(counts.oa_pending_fetch, totalAdmitted),
      note: "Public OA link or OpenAlex ID available; run fetch (optionally with OPENALEX_API_KEY)",
    },
    {
      key: "downloaded_unscanned",
      label: "Downloaded locally, awaiting scan/review",
      count: counts.downloaded_unscanned,
      pctOfTotal: pct(counts.downloaded_unscanned, totalAdmitted),
      note: "Local PDF on disk not yet scanned or triaged",
    },
    {
      key: "audited",
      label: "Locally audited / inspected",
      count: counts.audited,
      pctOfTotal: pct(counts.audited, totalAdmitted),
      note: "Scanned and triaged locally",
    },
  ];

  return {
    totalAdmitted,
    actualArticlesTotal,
    auditedCount: counts.audited,
    overallAuditedPct: pct(counts.audited, totalAdmitted),
    articleAuditedPct: pct(counts.audited, actualArticlesTotal),
    counts,
    rows,
  };
}

function summarizeSlice(label, works) {
  const audited = works.filter(
    (w) => w.reviewStatus && w.reviewStatus !== "unaudited" && w.reviewStatus !== "needs_verification",
  );
  const verifiedDiscrepancyPapers = audited.filter(
    (w) => w.reviewStatus === "verified_discrepancy" || w.reviewStatus === "published",
  );
  const flaggedUnverifiedPapers = works.filter((w) => w.reviewStatus === "flagged_unverified");
  const verifiedFindings = verifiedDiscrepancyPapers.reduce((acc, w) => {
    const count = (w.findings || []).filter((f) => f.verified !== false).length;
    return acc + count;
  }, 0);
  const totalPages = audited.reduce((acc, w) => acc + (Number(w.pageCount) || 0), 0);
  const findingsPer100Pages = totalPages > 0 ? Number(((verifiedFindings / totalPages) * 100).toFixed(2)) : null;
  const discrepancyRatePct =
    audited.length > 0 ? Number(((verifiedDiscrepancyPapers.length / audited.length) * 100).toFixed(1)) : null;

  const severityBreakdown = {
    criticalPapers: 0,
    highPapers: 0,
    mediumPapers: 0,
    lowPapers: 0,
    decisionErrorPapers: 0,
  };
  for (const w of verifiedDiscrepancyPapers) {
    const sev = highestVerifiedSeverity(w);
    if (sev === "CRITICAL") severityBreakdown.criticalPapers += 1;
    else if (sev === "HIGH") severityBreakdown.highPapers += 1;
    else if (sev === "LOW") severityBreakdown.lowPapers += 1;
    else severityBreakdown.mediumPapers += 1;
    if (hasDecisionError(w)) severityBreakdown.decisionErrorPapers += 1;
  }

  return {
    label,
    totalWorks: works.length,
    oaCount: works.filter((w) => w.isOa || w.oaPdfUrl || w.localPdfPath).length,
    retractedCount: works.filter((w) => w.isRetracted).length,
    correctionCount: works.filter((w) => w.hasCorrection).length,
    clearinghouseMatchedCount: works.filter((w) => Boolean(w.clearinghouseMatch)).length,
    auditedCount: audited.length,
    verifiedDiscrepancyPapers: verifiedDiscrepancyPapers.length,
    flaggedUnverifiedPapers: flaggedUnverifiedPapers.length,
    discrepancyRatePct,
    verifiedFindings,
    totalPages,
    findingsPer100Pages,
    severityBreakdown,
  };
}

export function computeCohortAnalytics(manifest) {
  const allWorks = (manifest.works || []).filter((w) => w.tier !== "excluded_homonym");
  const admitted = allWorks.filter((w) => w.tier === "seed" || w.tier === "tier1" || w.tier === "tier2");
  const seedAndTier1 = admitted.filter((w) => w.tier === "seed" || w.tier === "tier1");
  const tier2 = admitted.filter((w) => w.tier === "tier2");
  const quantitative = admitted.filter((w) => w.isQuantitative === true);
  const nonQuantitative = admitted.filter((w) => w.isQuantitative === false);
  const needsVerification = allWorks.filter((w) => w.tier === "needs_verification");

  // Breakdown by publisher DOI prefix
  const byPrefixMap = new Map();
  for (const w of admitted) {
    const prefix = w.doiPrefix || "(no-doi)";
    const label = w.publisher ? `${w.publisher} (${prefix})` : prefix;
    if (!byPrefixMap.has(prefix)) {
      byPrefixMap.set(prefix, { prefix, label, works: [] });
    }
    byPrefixMap.get(prefix).works.push(w);
  }
  const byPublisherPrefix = [...byPrefixMap.values()]
    .map((entry) => ({
      prefix: entry.prefix,
      ...summarizeSlice(entry.label, entry.works),
    }))
    .sort((a, b) => b.totalWorks - a.totalWorks || a.prefix.localeCompare(b.prefix));

  const coverageWaterfall = summarizeCoverageWaterfall(admitted);

  return {
    overall: summarizeSlice("All Admitted Works (Seed + Tier 1 + Tier 2)", admitted),
    seedAndTier1: summarizeSlice("Target Author(s) Only (Seed + Tier 1)", seedAndTier1),
    tier2: summarizeSlice("Co-author Ring Only (Tier 2 — excl. target author)", tier2),
    quantitative: summarizeSlice("Quantitative Papers Only", quantitative),
    nonQuantitative: summarizeSlice("Narrative / Non-Quantitative", nonQuantitative),
    needsVerificationCount: needsVerification.length,
    excludedHomonymsCount: (manifest.excludedHomonyms || []).length,
    coverageWaterfall,
    byPublisherPrefix,
  };
}
