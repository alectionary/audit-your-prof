import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeCohortAnalytics } from "../../src/analytics.mjs";
import {
  exportQueueBundle,
  generateCohortTableHtml,
  generateSpiderReportMarkdown,
  generateStudentLabBriefMarkdown,
  generateTweetSummary,
  generateTweetSummaryMarkdown,
} from "../../src/exporters.mjs";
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
      {
        doi: "10.1017/cbo9781139519526.001",
        doiPrefix: "10.1017",
        tier: "tier1",
        type: "book-chapter",
        title: "Handbook Chapter",
        year: 2020,
        isOa: false,
        reviewStatus: "unaudited",
      },
      {
        doi: "10.1037/t12345-000",
        doiPrefix: "10.1037",
        tier: "tier1",
        title: "Cognitive Load Scale",
        venue: "PsycTESTS Dataset",
        year: 2019,
        isOa: false,
        reviewStatus: "unaudited",
      },
      {
        doi: "10.1016/j.demo.2023.100001",
        doiPrefix: "10.1016",
        tier: "tier1",
        type: "article",
        title: "Closed Paywalled Study",
        year: 2023,
        isOa: false,
        reviewStatus: "unaudited",
      },
      {
        doi: "10.1016/j.demo.2024.100002",
        doiPrefix: "10.1016",
        tier: "tier2",
        type: "article",
        title: "Bot-Gated OA Study",
        year: 2024,
        isOa: true,
        oaPdfUrl: "https://publisher.example/gated.pdf",
        pdfFetchError: "HTTP 403",
        reviewStatus: "unaudited",
      },
    ],
    excludedHomonyms: [{ doi: "10.88888/h", title: "Kelp Study", year: 2024, reason: "Different university" }],
    clearinghouse: { status: "ok", screenedCount: 6, matchedCount: 0 },
  };

  const stats = computeCohortAnalytics(manifest);
  assert.equal(stats.overall.totalWorks, 6);
  assert.equal(stats.overall.auditedCount, 2);
  assert.equal(stats.overall.verifiedDiscrepancyPapers, 1);
  assert.equal(stats.overall.findingsPer100Pages, 5);
  assert.equal(stats.seedAndTier1.verifiedDiscrepancyPapers, 1);
  assert.equal(stats.seedAndTier1.severityBreakdown.highPapers, 1);
  assert.equal(stats.tier2.verifiedDiscrepancyPapers, 0);
  assert.equal(stats.excludedHomonymsCount, 1);

  // Exact mutually exclusive DOI coverage waterfall accounting
  const wf = stats.coverageWaterfall;
  assert.equal(wf.totalAdmitted, 6);
  assert.equal(wf.counts.audited, 2);
  assert.equal(wf.counts.books_and_chapters, 1);
  assert.equal(wf.counts.non_paper_stubs, 1);
  assert.equal(wf.counts.paywalled_closed_articles, 1);
  assert.equal(wf.counts.oa_blocked_or_failed, 1);
  assert.equal(wf.actualArticlesTotal, 4);
  assert.equal(wf.articleAuditedPct, 50);

  const brief = generateStudentLabBriefMarkdown(manifest);
  assert.match(brief, /Lab Literature Due-Diligence Brief/);
  assert.match(brief, /Coverage waterfall:/);
  assert.match(brief, /Authorship split \(verified discrepancies\):/);
  assert.match(brief, /Automated flags are starting points, not verdicts/);

  const report = generateSpiderReportMarkdown(manifest);
  assert.match(report, /Target Author vs\. Co-author Ring Split/);
  assert.match(report, /DOI Coverage Waterfall/);
  assert.match(report, /Excluded Homonyms Audit Log \(1\)/);

  const html = generateCohortTableHtml(manifest);
  assert.match(html, /Target Author\(s\) Only \(Seed \+ Tier 1\)/);
  assert.match(html, /Co-author Ring Only \(Tier 2/);
  assert.match(html, /DOI Coverage Waterfall/);

  const tmp = await mkdtemp(join(tmpdir(), "ayp-export-"));
  try {
    const out = await exportQueueBundle(manifest, tmp);
    assert.equal(out.written.length, 8);
    assert.ok(out.written.some((p) => p.endsWith("COHORT-SUMMARY.html")));
    assert.ok(out.written.some((p) => p.endsWith("TWEETS.md")));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("generateTweetSummary headlines seed paper CRITICAL/MEDIUM findings, summarizes spider web, credits pubbug.org, and notes not counter-checked", () => {
  const manifest = {
    title: "Seed Paper Audit",
    mode: "paper",
    seed: { doi: "10.99999/seed.2025", title: "Seed Study" },
    confirmedAuthors: [{ name: "Elena Vance", affiliations: ["Meridian State University"] }],
    works: [
      {
        doi: "10.99999/seed.2025",
        tier: "seed",
        title: "Seed Study",
        year: 2025,
        reviewStatus: "verified_discrepancy",
        findings: [
          {
            detector: "ml_metrics",
            severity: "CRITICAL",
            label: "Accuracy outside [Sens, Spec]",
            reported: "97%",
            computed: "[75%, 82%]",
            page: 7,
          },
        ],
      },
      {
        doi: "10.99999/t1.2024",
        tier: "tier1",
        title: "Author Followup",
        year: 2024,
        reviewStatus: "verified_discrepancy",
        findings: [
          {
            detector: "statcheck",
            severity: "MEDIUM",
            label: "p-value rounding discrepancy",
            reported: "p = .04",
            computed: "p = .061",
          },
        ],
      },
      {
        doi: "10.99999/t2.2023",
        tier: "tier2",
        title: "Coauthor Paper",
        year: 2023,
        reviewStatus: "verified_discrepancy",
        findings: [
          {
            detector: "grim",
            severity: "HIGH",
            label: "Impossible integer mean",
            reported: "M = 3.17 (N = 10)",
            computed: "not achievable",
          },
        ],
      },
    ],
    excludedHomonyms: [{ doi: "10.88888/h1", title: "Homonym", reason: "Other university" }],
  };

  const summary = generateTweetSummary(manifest);
  assert.equal(summary.headlineType, "seed_verified");
  assert.equal(summary.caveats.plainEnglish, true);
  assert.equal(summary.caveats.dedicatedCaveatTweet, true);
  assert.ok(summary.singlePost.chars <= 280, `Single post exceeded 280 chars: ${summary.singlePost.chars}`);
  assert.match(summary.singlePost.text, /10\.99999\/seed\.2025/);
  assert.match(summary.singlePost.text, /impossible accuracy score/i);
  assert.match(summary.singlePost.text, /pubbug\.org/i);
  assert.match(summary.singlePost.text, /not yet counter-checked by other models/i);

  assert.equal(summary.thread.length, 4, `Expected 4-tweet thread, got ${summary.thread.length}`);
  for (const tw of summary.thread) {
    assert.ok(tw.chars <= 280, `Thread tweet ${tw.index} exceeded 280 chars (${tw.chars}): ${tw.text}`);
  }
  assert.match(summary.thread[0].text, /^1\/4 /);
  assert.match(summary.thread[0].text, /10\.99999\/seed\.2025/);
  assert.match(summary.thread[0].text, /pubbug\.org/i);
  assert.match(summary.thread[1].text, /^2\/4 /);
  assert.match(summary.thread[1].text, /these authors' other open-access papers/i);
  assert.match(summary.thread[2].text, /^3\/4 /);
  assert.match(summary.thread[2].text, /original authors not involved/i);
  assert.match(summary.thread[3].text, /^4\/4 /);
  assert.match(summary.thread[3].text, /pubbug\.org/i);
  assert.match(summary.thread[3].text, /not yet double-checked by humans or other models/i);

  const md = generateTweetSummaryMarkdown(manifest);
  assert.match(md, /Copy-and-Paste Tweet Drafts/);
  assert.match(md, /Option 1: Single Post/);
  assert.match(md, /Option 2: Thread/);
  assert.match(md, /pubbug\.org/);
  assert.match(md, /not yet counter-checked by other models/i);
});
