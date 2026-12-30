import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  confirmSeedAuthors,
  expandTier1,
  expandTier2,
  initFromAuthorSeed,
  initFromPaperSeed,
  initFromTweetSeed,
  runClearinghouseScreen,
} from "../../src/orchestrator.mjs";
import { generateSpiderReportMarkdown, generateStudentLabBriefMarkdown } from "../../src/exporters.mjs";

function makeMockSources() {
  const worksByAuthor = {
    A1: [
      {
        doi: "10.99999/p1",
        doiPrefix: "10.99999",
        openalexId: "W1",
        title: "Retention Analytics 2025",
        year: 2025,
        venue: "EdTech Open",
        publisher: "Meridian Press",
        isOa: true,
        oaPdfUrl: "https://example.org/p1.pdf",
        isRetracted: false,
        authorships: [
          { authorId: "A1", displayName: "Elena Vance", rawAuthorName: "Elena Vance", orcid: "0000-0002-0000-0001", institutions: [{ id: "I1", name: "Meridian State University" }], rawAffiliations: ["Meridian State University"] },
          { authorId: "A2", displayName: "Marcus Chen", rawAuthorName: "Marcus Chen", orcid: "", institutions: [{ id: "I1", name: "Meridian State University" }], rawAffiliations: ["Meridian State University"] },
        ],
        sources: ["openalex"],
      },
      {
        doi: "10.99999/p2",
        doiPrefix: "10.99999",
        openalexId: "W2",
        title: "Syllabus Metrics 2024",
        year: 2024,
        venue: "EdTech Open",
        publisher: "Meridian Press",
        isOa: true,
        oaPdfUrl: "https://example.org/p2.pdf",
        isRetracted: false,
        authorships: [
          { authorId: "A1", displayName: "Elena Vance", rawAuthorName: "Elena Vance", orcid: "0000-0002-0000-0001", institutions: [{ id: "I1", name: "Meridian State University" }], rawAffiliations: ["Meridian State University"] },
          { authorId: "A2", displayName: "Marcus Chen", rawAuthorName: "Marcus Chen", orcid: "", institutions: [{ id: "I1", name: "Meridian State University" }], rawAffiliations: ["Meridian State University"] },
        ],
        sources: ["openalex"],
      },
      {
        doi: "10.88888/homonym",
        doiPrefix: "10.88888",
        openalexId: "W99",
        title: "Kelp Canopy Biomass",
        year: 2024,
        venue: "Marine Journal",
        publisher: "Ocean Press",
        isOa: false,
        oaPdfUrl: "",
        isRetracted: false,
        authorships: [
          { authorId: "A1", displayName: "Elena Vance", rawAuthorName: "Elena Vance", orcid: "", institutions: [{ id: "I99", name: "Northcoast Polytechnic" }], rawAffiliations: ["Department of Marine Botany, Northcoast Polytechnic"] },
        ],
        sources: ["openalex"],
      },
    ],
    A2: [
      {
        doi: "10.99999/lab-t2",
        doiPrefix: "10.99999",
        openalexId: "W3",
        title: "Lab Co-Author Benchmark Study",
        year: 2025,
        venue: "EdTech Open",
        publisher: "Meridian Press",
        isOa: true,
        oaPdfUrl: "https://example.org/t2.pdf",
        isRetracted: false,
        authorships: [
          { authorId: "A2", displayName: "Marcus Chen", rawAuthorName: "Marcus Chen", orcid: "", institutions: [{ id: "I1", name: "Meridian State University" }], rawAffiliations: ["Meridian State University"] },
        ],
        sources: ["openalex"],
      },
    ],
  };

  return {
    http: {
      async request(service) {
        if (service === "pubbug") {
          return {
            result: {
              content: [
                {
                  text: JSON.stringify({
                    results: [{ doi: "10.99999/p1", curatedCount: 1, communityCount: 0, recordIds: ["PB-0001"] }],
                  }),
                },
              ],
            },
          };
        }
        return null;
      },
    },
    ror: {
      async resolveInstitution() {
        return [{ ror: "https://ror.org/0demo1", displayName: "Meridian State University", aliases: ["MSU"], city: "Meridian", country: "US" }];
      },
    },
    openalex: {
      async resolveInstitutions() {
        return [{ id: "I1", displayName: "Meridian State University", ror: "https://ror.org/0demo1", country: "US", worksCount: 120 }];
      },
      async resolveAuthors() {
        return [
          {
            id: "A1",
            displayName: "Elena Vance",
            displayNameAlternatives: [],
            orcid: "0000-0002-0000-0001",
            worksCount: 3,
            citedByCount: 40,
            affiliations: [{ id: "I1", name: "Meridian State University", ror: "https://ror.org/0demo1", country: "US", years: [2024, 2025] }],
            lastKnownInstitutions: [{ id: "I1", name: "Meridian State University", ror: "https://ror.org/0demo1", country: "US" }],
          },
        ];
      },
      async getAuthorsByIds(ids) {
        return ids.includes("A1") ? this.resolveAuthors() : [];
      },
      async getWorksByInstitution() {
        return worksByAuthor.A1.slice(0, 1);
      },
      async getWorksByAuthorIds(ids) {
        return ids.flatMap((id) => worksByAuthor[id] || []);
      },
      async getWorkByDoi(doi) {
        return worksByAuthor.A1.find((w) => w.doi === doi) || null;
      },
    },
    crossref: {
      async getWorkByDoi() {
        return null;
      },
      async searchWorks() {
        return [];
      },
    },
    orcid: {
      async getWorks() {
        return [];
      },
    },
    zenodo: {
      async getRecord() {
        return null;
      },
    },
    twitter: {
      async resolveTweetPapers(url) {
        return {
          tweet: {
            id: "1900000000000000555",
            url: String(url),
            provider: "fxtwitter",
            authorName: "Methods Sleuth",
            authorHandle: "methodssleuth",
            createdAt: "2026-12-29T18:00:00Z",
            text: "Two papers from the same group worth checking: https://doi.org/10.99999/p1 and https://doi.org/10.99999/p2",
            urls: ["https://doi.org/10.99999/p1", "https://doi.org/10.99999/p2"],
            mediaUrls: [],
            quotedTweet: null,
          },
          papers: [
            { type: "doi", id: "10.99999/p1", doi: "10.99999/p1", sourceUrl: "https://doi.org/10.99999/p1", foundIn: "tweet" },
            { type: "doi", id: "10.99999/p2", doi: "10.99999/p2", sourceUrl: "https://doi.org/10.99999/p2", foundIn: "tweet" },
          ],
          unresolvedUrls: [],
          mediaUrls: [],
        };
      },
    },
  };
}

test("Author + Affiliation full spider pipeline disambiguates homonyms, expands Tier 1 & Tier 2, and screens PubBug", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ayp-contract-author-"));
  const sources = makeMockSources();
  try {
    const init = await initFromAuthorSeed(dir, { name: "Elena Vance", affiliation: "Meridian State University" }, { sources });
    assert.equal(init.manifest.candidateAuthors.length, 1);
    assert.equal(init.manifest.candidateAuthors[0].id, "A1");

    await confirmSeedAuthors(dir, ["A1"]);
    const t1 = await expandTier1(dir, { sources });
    assert.equal(t1.stats.tier1Added, 2);
    assert.equal(t1.stats.excludedHomonyms, 1);
    assert.equal(t1.stats.recurringCoauthors, 1);

    const t2 = await expandTier2(dir, { sources, topK: 5 });
    assert.equal(t2.stats.tier2Added, 1);

    const screened = await runClearinghouseScreen(dir, { sources });
    assert.equal(screened.clearinghouse.matchedCount, 1);
    const p1 = screened.manifest.works.find((w) => w.doi === "10.99999/p1");
    assert.equal(p1.clearinghouseMatch.curatedCount, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Paper-seed pipeline resolves DOI, extracts seed authors, and spiders Tier-1 works", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ayp-contract-paper-"));
  const sources = makeMockSources();
  try {
    const init = await initFromPaperSeed(dir, "https://doi.org/10.99999/p1", { sources });
    assert.equal(init.manifest.seed.doi, "10.99999/p1");
    assert.equal(init.manifest.works[0].tier, "seed");

    const t1 = await expandTier1(dir, { sources });
    assert.ok(t1.manifest.works.some((w) => w.doi === "10.99999/p2" && w.tier === "tier1"));
    assert.equal(t1.manifest.excludedHomonyms.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Multi-paper tweet-seed pipeline seeds all referenced papers, deduplicates authors, and excludes all seeds from Tier 1", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ayp-contract-tweet-"));
  const sources = makeMockSources();
  try {
    const init = await initFromTweetSeed(
      dir,
      "https://x.com/methodssleuth/status/1900000000000000555",
      { sources },
    );
    assert.equal(init.manifest.mode, "tweet");
    assert.equal(init.manifest.seed.doi, "10.99999/p1");
    assert.equal(init.manifest.seed.additionalSeeds.length, 1);
    assert.equal(init.manifest.seed.additionalSeeds[0].doi, "10.99999/p2");
    assert.equal(init.manifest.seed.tweet.authorHandle, "methodssleuth");

    // Both papers seeded as tier="seed", and shared authors deduplicated with both seedPaperDois recorded
    const seedWorks = init.manifest.works.filter((w) => w.tier === "seed");
    assert.equal(seedWorks.length, 2);
    const elena = init.manifest.candidateAuthors.find((a) => a.id === "A1");
    assert.ok(elena);
    assert.deepEqual(elena.seedPaperDois, ["10.99999/p1", "10.99999/p2"]);

    // Expanding Tier 1 should add Marcus Chen's other paper (10.99999/lab-t2) without duplicating either seed DOI
    const t1 = await expandTier1(dir, { sources });
    assert.equal(t1.stats.tier1Added, 1);
    assert.equal(t1.stats.excludedHomonyms, 1);
    const tier1Dois = t1.manifest.works.filter((w) => w.tier === "tier1").map((w) => w.doi);
    assert.deepEqual(tier1Dois, ["10.99999/lab-t2"]);

    // Exporters include tweet provenance and additional seed DOIs
    const reportMd = generateSpiderReportMarkdown(t1.manifest);
    assert.match(reportMd, /Seed Tweet.*@methodssleuth/);
    assert.match(reportMd, /10\.99999\/p2/);
    const briefMd = generateStudentLabBriefMarkdown(t1.manifest);
    assert.match(briefMd, /Source tweet.*@methodssleuth/);

    // Selecting a single paper (--paper 2) seeds only that paper
    const dirSingle = await mkdtemp(join(tmpdir(), "ayp-contract-tweet-one-"));
    try {
      const single = await initFromPaperSeed(
        dirSingle,
        "https://x.com/methodssleuth/status/1900000000000000555",
        { sources, selectedPaper: "2" },
      );
      assert.equal(single.manifest.seed.doi, "10.99999/p2");
      assert.equal(single.manifest.works.filter((w) => w.tier === "seed").length, 1);
    } finally {
      await rm(dirSingle, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
