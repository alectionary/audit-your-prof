import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizePubBugFindings, PubBugAdapter } from "../../src/pubbug-adapter.mjs";

const REQUIRE_LIVE = process.env.PUBBUG_REQUIRE_LIVE === "1";

test("Live PubBug CLI seam verifies a local paper and detects an impossible p-value", async (t) => {
  const adapter = new PubBugAdapter();
  const info = await adapter.getEngineInfo();
  if (!info.available) {
    if (REQUIRE_LIVE) {
      assert.fail(`PUBBUG_REQUIRE_LIVE=1 but PubBug CLI was not available at ${info.resolvedPath}`);
    }
    t.skip("No local PubBug checkout available (set PUBBUG_BIN or PUBBUG_REQUIRE_LIVE=1 to enforce)");
    return;
  }

  const dir = await mkdtemp(join(tmpdir(), "ayp-live-seam-"));
  try {
    const samplePaper = join(dir, "sample-paper.md");
    await writeFile(
      samplePaper,
      [
        "# Sample Study",
        "",
        "## Results",
        "The treatment group differed significantly from controls, t(48) = 1.12, p = .012.",
      ].join("\n"),
      "utf8",
    );
    const res = await adapter.verifyFile(samplePaper);
    const findings = normalizePubBugFindings(res.report);
    assert.ok(findings.length >= 1, `Expected live PubBug to flag t(48)=1.12, p=.012; got: ${JSON.stringify(res.report)}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
