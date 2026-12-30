import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { runCli } from "../../bin/audit-your-prof.mjs";
import { createAppHandler } from "../../src/server.mjs";

async function invokeHandler(handler, method, url, bodyObj = null) {
  const payload = bodyObj !== null ? [Buffer.from(JSON.stringify(bodyObj))] : [];
  const req = Readable.from(payload);
  req.method = method;
  req.url = url;

  let statusCode = 200;
  let headers = {};
  const chunks = [];
  const res = {
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = hdrs;
    },
    end(data = "") {
      if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
    },
  };

  await handler(req, res);

  const text = Buffer.concat(chunks).toString("utf8");
  return {
    status: statusCode,
    headers,
    text,
    json() {
      return JSON.parse(text);
    },
  };
}

test("Local app handler serves UI, Hub Demo Lab, Brief export, and preflight-gated PubBug handoff", async () => {
  const ws = await mkdtemp(join(tmpdir(), "ayp-e2e-ws-"));
  const handler = createAppHandler({ workspaceDir: ws });
  try {
    const htmlRes = await invokeHandler(handler, "GET", "/");
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.text, /Audit Your Prof/);

    const hubRes = await invokeHandler(handler, "GET", "/api/hub/labs");
    assert.equal(hubRes.status, 200);
    assert.ok(hubRes.json().labs.some((l) => l.kind === "example"), "Demo Lab should appear in Hub");

    const clonedRes = await invokeHandler(handler, "POST", "/api/hub/clone-demo");
    assert.equal(clonedRes.status, 200);
    const cloned = clonedRes.json();
    assert.match(cloned.manifest.title, /Meridian State University/);
    assert.equal(cloned.analytics.excludedHomonymsCount, 1);

    const briefRes = await invokeHandler(handler, "GET", "/api/export/brief");
    assert.equal(briefRes.status, 200);
    assert.match(briefRes.text, /Lab Literature Due-Diligence Brief/);

    const tweetsRes = await invokeHandler(handler, "GET", "/api/export/tweets");
    assert.equal(tweetsRes.status, 200);
    const tweets = tweetsRes.json();
    assert.ok(tweets.singlePost.chars <= 280);
    assert.match(tweets.singlePost.text, /pubbug\.org/i);
    assert.match(tweets.singlePost.text, /not yet counter-checked by other models/i);

    const tweetsMdRes = await invokeHandler(handler, "GET", "/api/export/tweets.md");
    assert.equal(tweetsMdRes.status, 200);
    assert.match(tweetsMdRes.text, /Copy-and-Paste Tweet Drafts/);

    const handoffRes = await invokeHandler(handler, "POST", "/api/paper/handoff", {
      paperId: "10.99999/demo.2025.001",
    });
    assert.equal(handoffRes.status, 200);
    const handoff = handoffRes.json();
    assert.equal(handoff.ready, true);
    assert.ok(handoff.contributeUrl.startsWith("https://pubbug.org/contribute#draft="));
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("CLI status and handoff commands run cleanly on bundled Meridian Demo Lab", async () => {
  const demoDir = resolve("examples/meridian-lab-demo");
  const codeStatus = await runCli(["status", "--dir", demoDir, "--json"]);
  assert.equal(codeStatus, 0);

  const codeHandoff = await runCli(["handoff", "10.99999/demo.2025.001", "--dir", demoDir, "--json"]);
  assert.equal(codeHandoff, 0);

  const codeTweets = await runCli(["export", "--format", "tweets", "--dir", demoDir, "--json"]);
  assert.equal(codeTweets, 0);
});

test("Server /api/seed/tweet/preview, /api/seed/paper, and CLI tweet/seed accept Twitter/X URLs", async () => {
  const ws = await mkdtemp(join(tmpdir(), "ayp-e2e-tweet-"));
  const mockSourcesFactory = () => ({
    twitter: {
      async resolveTweetPapers(url) {
        return {
          tweet: {
            id: "1900000000000000777",
            url: String(url),
            provider: "fxtwitter",
            authorName: "Peer Reviewer",
            authorHandle: "peerrev",
            createdAt: "2026-12-29T20:00:00Z",
            text: "Interesting study: https://doi.org/10.99999/tweet.demo",
            urls: ["https://doi.org/10.99999/tweet.demo"],
            mediaUrls: [],
            quotedTweet: null,
          },
          papers: [
            { type: "doi", id: "10.99999/tweet.demo", doi: "10.99999/tweet.demo", sourceUrl: "https://doi.org/10.99999/tweet.demo", foundIn: "tweet" },
          ],
          unresolvedUrls: [],
          mediaUrls: [],
        };
      },
    },
    openalex: {
      async getWorkByDoi(doi) {
        return {
          doi,
          doiPrefix: "10.99999",
          openalexId: "W777",
          title: "Tweet-Seeded Demo Study",
          year: 2025,
          venue: "Journal of Open Checks",
          publisher: "Demo Press",
          isOa: true,
          oaPdfUrl: "https://example.org/tweet.pdf",
          authorships: [
            {
              authorId: "A777",
              displayName: "Ada Lovelace",
              rawAuthorName: "Ada Lovelace",
              orcid: "0000-0001-0000-0777",
              institutions: [{ id: "I777", name: "Analytical Institute" }],
              rawAffiliations: ["Analytical Institute"],
            },
          ],
          sources: ["openalex"],
        };
      },
      async getAuthorsByIds() {
        return [
          {
            id: "A777",
            displayName: "Ada Lovelace",
            displayNameAlternatives: [],
            orcid: "0000-0001-0000-0777",
            worksCount: 5,
            citedByCount: 50,
            affiliations: [{ id: "I777", name: "Analytical Institute", country: "GB", years: [2025] }],
            lastKnownInstitutions: [{ id: "I777", name: "Analytical Institute", country: "GB" }],
          },
        ];
      },
      async resolveAuthors() {
        return [];
      },
    },
    crossref: { async getWorkByDoi() { return null; } },
    zenodo: { async getRecord() { return null; } },
  });

  const handler = createAppHandler({ workspaceDir: ws, sourcesFactory: mockSourcesFactory });
  try {
    const previewRes = await invokeHandler(handler, "POST", "/api/seed/tweet/preview", {
      url: "https://x.com/peerrev/status/1900000000000000777",
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.json().papers.length, 1);
    assert.equal(previewRes.json().papers[0].doi, "10.99999/tweet.demo");

    const seedRes = await invokeHandler(handler, "POST", "/api/seed/paper", {
      input: "https://x.com/peerrev/status/1900000000000000777",
    });
    assert.equal(seedRes.status, 200);
    const body = seedRes.json();
    assert.equal(body.manifest.mode, "tweet");
    assert.equal(body.manifest.seed.doi, "10.99999/tweet.demo");
    assert.equal(body.manifest.seed.tweet.authorHandle, "peerrev");

    const cliDir = join(ws, "cli-tweet");
    const inspectCode = await runCli(
      ["tweet", "https://x.com/peerrev/status/1900000000000000777", "--inspect-only", "--json"],
      { sourcesFactory: mockSourcesFactory },
    );
    assert.equal(inspectCode, 0);

    const seedCode = await runCli(
      ["seed", "https://x.com/peerrev/status/1900000000000000777", "--dir", cliDir, "--json"],
      { sourcesFactory: mockSourcesFactory },
    );
    assert.equal(seedCode, 0);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});
