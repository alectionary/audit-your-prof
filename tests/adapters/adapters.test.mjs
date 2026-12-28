import assert from "node:assert/strict";
import test from "node:test";
import { normalizePubBugFindings, PubBugAdapter, resolvePubBugInvocation } from "../../src/pubbug-adapter.mjs";
import { applyVerificationBundle, buildPaperVerificationPrompt, detectAiBackends, extractVerificationBundle } from "../../src/ai-runner.mjs";

test("normalizePubBugFindings flattens all PubBug detector buckets", () => {
  const flat = normalizePubBugFindings({
    statChecks: [{ id: "s1", detector: "statcheck", severity: "HIGH", label: "t mismatch", reported: "p = .01", computed: "p = .30" }],
    advancedChecks: [{ id: "a1", detector: "ml_metrics", severity: "CRITICAL", label: "acc > max(sens, spec)" }],
    logicChecks: [{ id: "l1", detector: "impossible_metric_bound", severity: "HIGH", label: "df=0" }],
  });
  assert.equal(flat.length, 3);
  assert.equal(flat[0].detector, "statcheck");
  assert.equal(flat[1].severity, "CRITICAL");
});

test("PubBugAdapter resolves configured binary and falls back gracefully when unavailable", async () => {
  const inv = resolvePubBugInvocation("/nonexistent/pubbug-bin", {
    env: {},
    parentDir: "/nonexistent-parent-dir",
    cwd: "/nonexistent-cwd-dir",
  });
  assert.equal(inv.command, "pubbug");

  const adapter = new PubBugAdapter({ pubbugBin: "auto" });
  const info = await adapter.getEngineInfo();
  assert.equal(typeof info.available, "boolean");
});

test("AI runner builds prompts and applies fenced JSON verification bundles", () => {
  const paper = {
    doi: "10.99999/demo.1",
    title: "Demo Paper",
    year: 2025,
    reviewStatus: "flagged_unverified",
    findings: [{ id: "f1", detector: "statcheck", severity: "HIGH", label: "p mismatch" }],
  };
  const prompt = buildPaperVerificationPrompt(paper);
  assert.match(prompt, /10\.99999\/demo\.1/);
  assert.match(prompt, /f1|statcheck/);

  const raw = 'Sure, here is the verified result:\n```json\n{"doi":"10.99999/demo.1","reviewStatus":"verified_discrepancy","isQuantitative":true,"pageCount":12,"reviewNote":"Confirmed on p.4","verifiedFindings":[{"id":"f1","verified":true,"page":4,"note":"Exact match"}]}\n```';
  const bundle = extractVerificationBundle(raw);
  applyVerificationBundle(paper, bundle);
  assert.equal(paper.reviewStatus, "verified_discrepancy");
  assert.equal(paper.pageCount, 12);
  assert.equal(paper.findings[0].verified, true);
  assert.equal(paper.findings[0].page, 4);

  const backends = detectAiBackends({ searchPath: "" });
  assert.equal(backends.length, 6);
  assert.ok(backends.every((b) => b.available === false));
});
