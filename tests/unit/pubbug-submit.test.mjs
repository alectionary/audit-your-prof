import assert from "node:assert/strict";
import test from "node:test";
import { submitPaperToPubBug } from "../../src/pubbug-submit.mjs";

function makeVerifiedPaper(overrides = {}) {
  return {
    id: "10.99999/demo.2025.001",
    doi: "10.99999/demo.2025.001",
    title: "Demo Quantitative Paper",
    reviewStatus: "verified_discrepancy",
    reviewNote: "Confirmed Table 2 on page 7 visually against original PDF.",
    localPdfPath: "/tmp/demo.pdf",
    pdfSha256: "a".repeat(64),
    findings: [
      {
        id: "f1",
        detector: "statcheck",
        severity: "HIGH",
        label: "Two-tailed p mismatch for t(48) = 1.12",
        reported: "p = .012",
        computed: "p = .268",
        excerpt: "t(48) = 1.12, p = .012",
        page: 6,
        verified: true,
      },
    ],
    ...overrides,
  };
}

function makeMockMcpHttp(handlers) {
  const calls = [];
  return {
    calls,
    async request(service, url, opts) {
      const payload = JSON.parse(opts.body);
      const toolName = payload.params.name;
      calls.push({ service, url, toolName, args: payload.params.arguments, headers: opts.headers });
      const fn = handlers[toolName];
      if (!fn) throw new Error(`Unexpected MCP tool call: ${toolName}`);
      const out = await fn(payload.params.arguments, opts.headers);
      return { result: { content: [{ text: JSON.stringify(out) }] } };
    },
  };
}

test("submitPaperToPubBug blocks unverified papers before making any network call", async () => {
  const httpClient = makeMockMcpHttp({});
  const res = await submitPaperToPubBug(makeVerifiedPaper({ reviewStatus: "flagged_unverified" }), { httpClient });
  assert.equal(res.status, "blocked");
  assert.equal(httpClient.calls.length, 0);
});

test("submitPaperToPubBug skips duplicate DOIs already covered in lookup_paper", async () => {
  const httpClient = makeMockMcpHttp({
    lookup_paper: () => ({ curated: [{ id: "PB-100" }], community: [] }),
  });
  const res = await submitPaperToPubBug(makeVerifiedPaper(), { httpClient, apiKey: "pb_ag_testkey" });
  assert.equal(res.status, "already_covered");
  assert.equal(res.existingCount, 1);
  assert.equal(httpClient.calls.length, 1);
});

test("submitPaperToPubBug hard-blocks when live preflight_anti_fp returns BLOCK_LIKELY_FP", async () => {
  const httpClient = makeMockMcpHttp({
    lookup_paper: () => ({ curated: [], community: [] }),
    preflight_anti_fp: () => ({ verdict: "BLOCK_LIKELY_FP", reason: "Likely 1-tailed test" }),
  });
  const res = await submitPaperToPubBug(makeVerifiedPaper(), { httpClient, apiKey: "pb_ag_testkey" });
  assert.equal(res.status, "blocked_preflight");
  assert.equal(res.submitted, false);
  assert.equal(httpClient.calls.length, 2);
});

test("submitPaperToPubBug publishes via agent_contribute when pb_ag_ API key is set and preflight passes", async () => {
  const httpClient = makeMockMcpHttp({
    lookup_paper: () => ({ curated: [], community: [] }),
    preflight_anti_fp: () => ({ verdict: "PASS" }),
    agent_contribute: (args, headers) => {
      assert.equal(args.kind, "note");
      assert.equal(args.doi, "10.99999/demo.2025.001");
      assert.equal(headers.Authorization, "Bearer pb_ag_testkey");
      return { id: "C-9999", url: "https://pubbug.org/records/C-9999" };
    },
  });
  const paper = makeVerifiedPaper();
  const res = await submitPaperToPubBug(paper, { httpClient, apiKey: "pb_ag_testkey" });
  assert.equal(res.status, "published");
  assert.equal(res.submitted, true);
  assert.equal(res.recordUrl, "https://pubbug.org/records/C-9999");
  assert.equal(paper.reviewStatus, "published");
  assert.equal(paper.publishedUrl, "https://pubbug.org/records/C-9999");
});

test("submitPaperToPubBug falls back cleanly to keyless handoff_review when no API key is configured", async () => {
  const prevKey = process.env.PUBBUG_API_KEY;
  delete process.env.PUBBUG_API_KEY;
  try {
    const httpClient = makeMockMcpHttp({
      lookup_paper: () => ({ curated: [], community: [] }),
      preflight_anti_fp: () => ({ verdict: "PASS" }),
      handoff_review: () => ({
        contributeUrl: "https://pubbug.org/contribute#draft=official",
        studioUrl: "https://pubbug.org/studio#import=official",
      }),
    });
    const paper = makeVerifiedPaper();
    const res = await submitPaperToPubBug(paper, {
      httpClient,
      apiKey: "",
      settingsPath: "/nonexistent/settings.json",
    });
    assert.equal(res.status, "handoff_ready");
    assert.equal(res.contributeUrl, "https://pubbug.org/contribute#draft=official");
  } finally {
    if (prevKey !== undefined) process.env.PUBBUG_API_KEY = prevKey;
  }
});
