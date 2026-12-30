import assert from "node:assert/strict";
import test from "node:test";
import { PoliteHttpClient } from "../../src/rate-limit.mjs";
import {
  extractPaperIdentifiersFromHtml,
  extractPaperIdentifiersFromString,
  isTweetUrl,
  parseTweetUrl,
  TwitterSource,
} from "../../src/sources/twitter.mjs";

test("parseTweetUrl recognizes twitter.com, x.com, mobile, /i/web, and mirror status URLs", () => {
  assert.deepEqual(parseTweetUrl("https://twitter.com/DataColada/status/1823456789012345678?s=20"), {
    id: "1823456789012345678",
    handle: "DataColada",
    canonicalUrl: "https://x.com/DataColada/status/1823456789012345678",
  });
  assert.deepEqual(parseTweetUrl("https://x.com/MicrobiomDigest/status/1900000000000000001/photo/1"), {
    id: "1900000000000000001",
    handle: "MicrobiomDigest",
    canonicalUrl: "https://x.com/MicrobiomDigest/status/1900000000000000001",
  });
  assert.deepEqual(parseTweetUrl("https://x.com/i/web/status/1900000000000000002"), {
    id: "1900000000000000002",
    handle: "",
    canonicalUrl: "https://x.com/i/status/1900000000000000002",
  });
  assert.equal(isTweetUrl("https://fxtwitter.com/researcher/status/1900000000000000003"), true);
  assert.equal(isTweetUrl("https://mobile.twitter.com/researcher/status/1900000000000000004"), true);
  assert.equal(isTweetUrl("https://x.com/researcher"), false);
  assert.equal(isTweetUrl("https://doi.org/10.1038/s41586-024-07123-4"), false);
});

test("extractPaperIdentifiersFromString extracts DOIs, arXiv, bioRxiv, PubMed, PMC, Zenodo, SSRN, and Nature URLs", () => {
  const mixed = [
    "Paper 1: https://www.biorxiv.org/content/10.1101/2024.05.01.592001v2.full",
    "Paper 2: https://arxiv.org/abs/2401.12345v3",
    "Paper 3: https://pubmed.ncbi.nlm.nih.gov/38123456/",
    "Paper 4: https://pmc.ncbi.nlm.nih.gov/articles/PMC10812345/",
    "Paper 5: https://zenodo.org/records/1234567",
    "Paper 6: https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4567890",
    "Paper 7: https://www.nature.com/articles/s41586-024-07123-4",
    "Paper 8: https://osf.io/preprints/psyarxiv/abc12",
  ].join("\n");

  const refs = extractPaperIdentifiersFromString(mixed);
  const dois = refs.map((r) => r.doi).filter(Boolean);
  assert.ok(dois.includes("10.1101/2024.05.01.592001"), `Missing bioRxiv DOI in ${JSON.stringify(dois)}`);
  assert.ok(dois.includes("10.48550/arxiv.2401.12345"), `Missing arXiv DOI in ${JSON.stringify(dois)}`);
  assert.ok(dois.includes("10.5281/zenodo.1234567"), `Missing Zenodo DOI in ${JSON.stringify(dois)}`);
  assert.ok(dois.includes("10.2139/ssrn.4567890"), `Missing SSRN DOI in ${JSON.stringify(dois)}`);
  assert.ok(dois.includes("10.1038/s41586-024-07123-4"), `Missing Nature DOI in ${JSON.stringify(dois)}`);
  assert.ok(dois.includes("10.31234/osf.io/abc12"), `Missing PsyArXiv DOI in ${JSON.stringify(dois)}`);
  assert.ok(refs.some((r) => r.type === "pmid" && r.pmid === "38123456"));
  assert.ok(refs.some((r) => r.type === "pmcid" && r.pmcid === "PMC10812345"));
});

test("extractPaperIdentifiersFromHtml extracts citation_doi, prism.doi, and citation_pmid from HTML", () => {
  const html = `<!doctype html><html><head>
    <meta name="citation_doi" content="10.99999/demo.html.1" />
    <meta name="citation_pmid" content="39000111" />
  </head><body>Paper page</body></html>`;
  const refs = extractPaperIdentifiersFromHtml(html, "https://journal.example/article/42");
  assert.equal(refs.length, 2);
  assert.equal(refs[0].doi, "10.99999/demo.html.1");
  assert.equal(refs[1].pmid, "39000111");
});

test("TwitterSource.resolveTweetPapers extracts papers from main tweet, quoted tweet, and redirected landing pages", async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.startsWith("https://api.fxtwitter.com/")) {
      return new Response(
        JSON.stringify({
          tweet: {
            id: "1900000000000000111",
            url: "https://x.com/auditor/status/1900000000000000111",
            text: "Look at Table 2 in https://t.co/shortPaperA and also this preprint https://arxiv.org/abs/2501.00001",
            author: { name: "Science Auditor", screen_name: "auditor" },
            created_at: "2026-12-29T12:00:00Z",
            raw_text: {
              facets: [
                {
                  type: "url",
                  original: "https://t.co/shortPaperA",
                  replacement: "https://journal.example/articles/item-42",
                },
              ],
            },
            quote: {
              id: "1900000000000000099",
              url: "https://x.com/labpi/status/1900000000000000099",
              text: "Excited to share our new paper https://doi.org/10.99999/quoted.2025",
              author: { name: "Lab PI", screen_name: "labpi" },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u === "https://journal.example/articles/item-42") {
      return new Response(
        `<html><head><meta name="citation_doi" content="10.99999/main.2025"></head></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const http = new PoliteHttpClient({ fetchImpl, rateLimits: { twitter: 100, web: 100 }, retries: 0 });
  const twitter = new TwitterSource(http);
  const res = await twitter.resolveTweetPapers("https://x.com/auditor/status/1900000000000000111");

  assert.equal(res.tweet.authorHandle, "auditor");
  assert.equal(res.tweet.provider, "fxtwitter");
  const dois = res.papers.map((p) => p.doi);
  assert.deepEqual(dois, [
    "10.48550/arxiv.2501.00001",
    "10.99999/quoted.2025",
    "10.99999/main.2025",
  ]);
});

test("TwitterSource.fetchTweet falls back to Twitter Syndication when FxTwitter fails", async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.startsWith("https://api.fxtwitter.com/")) {
      return new Response("unavailable", { status: 503 });
    }
    if (u.startsWith("https://cdn.syndication.twimg.com/tweet-result")) {
      return new Response(
        JSON.stringify({
          id_str: "1900000000000000222",
          text: "Checking https://t.co/xyz",
          user: { name: "Fallback User", screen_name: "fallback_u" },
          entities: {
            urls: [{ url: "https://t.co/xyz", expanded_url: "https://doi.org/10.99999/fallback.1" }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const http = new PoliteHttpClient({ fetchImpl, rateLimits: { twitter: 100, web: 100 }, retries: 0 });
  const twitter = new TwitterSource(http);
  const res = await twitter.resolveTweetPapers("https://twitter.com/fallback_u/status/1900000000000000222");

  assert.equal(res.tweet.provider, "syndication");
  assert.equal(res.papers.length, 1);
  assert.equal(res.papers[0].doi, "10.99999/fallback.1");
});

test("TwitterSource.resolveTweetPapers resolves ScienceDirect PII URLs via CrossRef alternative-id", async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.startsWith("https://api.fxtwitter.com/")) {
      return new Response(
        JSON.stringify({
          tweet: {
            id: "1900000000000000333",
            url: "https://x.com/auditor/status/1900000000000000333",
            text: "Check https://www.sciencedirect.com/science/article/abs/pii/S0191886923002295",
            author: { name: "Science Auditor", screen_name: "auditor" },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u === "https://api.crossref.org/works?filter=alternative-id:S0191886923002295&rows=1") {
      return new Response(
        JSON.stringify({
          message: { items: [{ DOI: "10.1016/j.paid.2023.112306" }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("blocked", { status: 403 });
  };

  const http = new PoliteHttpClient({ fetchImpl, rateLimits: { twitter: 100, crossref: 100, web: 100 }, retries: 0 });
  const twitter = new TwitterSource(http);
  const res = await twitter.resolveTweetPapers("https://x.com/auditor/status/1900000000000000333");

  assert.equal(res.papers.length, 1);
  assert.equal(res.papers[0].doi, "10.1016/j.paid.2023.112306");
  assert.equal(res.unresolvedUrls.length, 0);
});
