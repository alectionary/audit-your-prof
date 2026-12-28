import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeCohortAnalytics } from "../../src/analytics.mjs";
import { exportQueueBundle, generateSpiderReportMarkdown, generateStudentLabBriefMarkdown } from "../../src/exporters.mjs";
import { deduplicateWorks, rankRecurringCoauthors } from "../../src/network.mjs";

test("deduplicateWorks merges dual-registered alias DOIs with identical title + year", () => {
  const deduped = deduplicateWorks([
    { doi: "10.62486/mo202551", title: "Factors Influencing Academic Performance", year: 2025, sources: ["openalex"] },
    { doi: "10.62486/agmu202551", title: "Factors Influencing Academic Performance", year: 2025, sources: ["crossref"] },
  ]);
  assert.equal(deduped.length, 1);
  assert.deepEqual(deduped[0].aliasDois, ["10.62486/agmu202551"]);
});

test("rankRecurringCoauthors ranks recurring lab collaborators and excludes seed authors", () => {
  const seedAuthors = [{ name: "Elena Vance", openalexIds: ["A1"], institutionIds: ["I1"] }];
  const tier1 = [
    {
      doi: "10.1/a",
      authorships: [
        { authorId: "A1", displayName: "Elena Vance", institutions: [{ id: "I1", name: "Meridian State" }] },
        { authorId: "A2", displayName: "Marcus Chen", institutions: [{ id: "I1", name: "Meridian State" }] },
      ],
    },
    {
      doi: "10.1/b",
      authorships: [
        { authorId: "A1", displayName: "Elena Vance", institutions: [{ id: "I1", name: "Meridian State" }] },
        { authorId: "A2", displayName: "Marcus Chen", institutions: [{ id: "I1", name: "Meridian State" }] },
        { authorId: "A3", displayName: "One Off", institutions: [] },
      ],
    },
  ];
  const ranked = rankRecurringCoauthors(tier1, seedAuthors, { minSharedPapers: 2 });
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].name, "Marcus Chen");
  assert.equal(ranked[0].sameInstitutionAsSeed, true);
});

test("analytics and exporters emit clean neutral Markdown briefs, Spider Reports, and CSV bundles", async () => {
  const manifest = {
    title: "Dr. Elena Vance · Meridian State University",
    mode: "author",
    query: { name: "Elena Vance", affiliation: "Meridian State University" },
    confirmedAuthors: [{ name: "Elena Vance", orcid: "0000-0002-0000-0001", openalexIds: ["A1"], affiliations: ["Meridian State University"] }],
    works: [
      {
        doi: "10.99999/a",
        doiPrefix: "10.99999",
        tier: "tier1",
        title: "Paper A",
        year: 2025,
        venue: "Demo Journal",
        publisher: "Meridian Press",
        isOa: true,
        isQuantitative: true,
        pageCount: 10,
        reviewStatus: "verified_discrepancy",
        findings: [{ detector: "statcheck", severity: "HIGH", label: "p mismatch", reported: ".01", computed: ".25" }],
      },
      {
        doi: "10.99999/b",
        doiPrefix: "10.99999",
        tier: "tier2",
        title: "Paper B",
        year: 2024,
        venue: "Demo Journal",
        publisher: "Meridian Press",
        isOa: true,
        isQuantitative: true,
        pageCount: 10,
        reviewStatus: "clean",
        findings: [],
      },
    ],
    excludedHomonyms: [{ doi: "10.88888/h", title: "Kelp Study", year: 2024, reason: "Different university" }],
    clearinghouse: { status: "ok", screenedCount: 2, matchedCount: 0 },
  };

  const stats = computeCohortAnalytics(manifest);
  assert.equal(stats.overall.totalWorks, 2);
  assert.equal(stats.overall.auditedCount, 2);
  assert.equal(stats.overall.verifiedDiscrepancyPapers, 1);
  assert.equal(stats.overall.findingsPer100Pages, 5);
  assert.equal(stats.excludedHomonymsCount, 1);

  const brief = generateStudentLabBriefMarkdown(manifest);
  assert.match(brief, /Lab Literature Due-Diligence Brief/);
  assert.match(brief, /Automated flags are starting points, not verdicts/);

  const report = generateSpiderReportMarkdown(manifest);
  assert.match(report, /Excluded Homonyms Audit Log \(1\)/);

  const tmp = await mkdtemp(join(tmpdir(), "ayp-export-"));
  try {
    const out = await exportQueueBundle(manifest, tmp);
    assert.equal(out.written.length, 6);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
