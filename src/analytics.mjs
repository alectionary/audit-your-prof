/**
 * Cohort-level descriptive analytics (mirrors SPIDER-REPORT.md tables).
 * Strictly factual counts — never computes personal "grades" or misconduct scores.
 */

function summarizeSlice(label, works) {
  const audited = works.filter((w) => w.reviewStatus && w.reviewStatus !== "unaudited" && w.reviewStatus !== "needs_verification");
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

  return {
    overall: summarizeSlice("All Admitted Works (Seed + Tier 1 + Tier 2)", admitted),
    seedAndTier1: summarizeSlice("Professor's Works (Seed + Tier 1)", seedAndTier1),
    tier2: summarizeSlice("Lab & Collaborator Network (Tier 2)", tier2),
    quantitative: summarizeSlice("Quantitative Papers Only", quantitative),
    nonQuantitative: summarizeSlice("Narrative / Non-Quantitative", nonQuantitative),
    needsVerificationCount: needsVerification.length,
    excludedHomonymsCount: (manifest.excludedHomonyms || []).length,
    byPublisherPrefix,
  };
}
