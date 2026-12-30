import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildInfographicSpec,
  exportTweetInfographics,
  findHeadlessBrowser,
  parseInterval,
  renderReceiptCardHtml,
  renderScorecardHtml,
} from "../../src/infographics.mjs";

const DEMO_MANIFEST = {
  title: "Assortative Mating Seed Audit",
  mode: "paper",
  seed: { doi: "10.1038/s41562-023-01672-z", title: "Evidence of correlations between human partners" },
  confirmedAuthors: [{ name: "Tanya B. Horwitz", affiliations: ["University of Colorado Boulder"] }],
  works: [
    {
      doi: "10.1038/s41562-023-01672-z",
      tier: "seed",
      title: "Evidence of correlations between human partners",
      venue: "Nature Human Behaviour",
      year: 2023,
      reviewStatus: "verified_discrepancy",
      findings: [
        {
          detector: "clinical_ci_p",
          severity: "HIGH",
          label: "Copy-pasted confidence interval on Smoking quantity",
          reported: "0.29 (0.07, 0.68)",
          computed: "0.29 (0.17, 0.41)",
          page: 4,
          verified: true,
        },
      ],
    },
    {
      doi: "10.3389/fpsyg.2021.703280",
      tier: "tier1",
      title: "Author Followup Study",
      year: 2021,
      reviewStatus: "verified_discrepancy",
      findings: [
        {
          detector: "statcheck",
          severity: "CRITICAL",
          label: "Mismatched p-values that flip significance",
          reported: "p = 0.003",
          computed: "p = 0.124",
          verified: true,
        },
      ],
    },
    {
      doi: "10.1093/gerona/glag131",
      tier: "tier2",
      title: "Coauthor Separate Study",
      year: 2026,
      reviewStatus: "verified_discrepancy",
      findings: [
        {
          detector: "clinical_ci_p",
          severity: "CRITICAL",
          label: "Hazard ratio outside its own confidence interval",
          reported: "2.02 (2.10, 2.31)",
          computed: "2.20 (2.10, 2.31)",
          verified: true,
        },
      ],
    },
  ],
  excludedHomonyms: [{ doi: "10.5281/zenodo.23675841", reason: "Different researcher" }],
};

test("parseInterval parses point+interval, bare intervals, and detects inverted bounds", () => {
  assert.deepEqual(parseInterval("0.29 (0.07, 0.68)"), { point: 0.29, low: 0.07, high: 0.68, inverted: false });
  assert.deepEqual(parseInterval("[0.17, 0.41]"), { point: null, low: 0.17, high: 0.41, inverted: false });
  assert.deepEqual(parseInterval("0.27 (0.37, 0.17)"), { point: 0.27, low: 0.17, high: 0.37, inverted: true });
  assert.equal(parseInterval("p = 0.003"), null);
});

test("buildInfographicSpec and HTML renderers emit plain-English 1600x900 cards with baked-in pubbug.org caveats", () => {
  const spec = buildInfographicSpec(DEMO_MANIFEST);
  assert.equal(spec.width, 1600);
  assert.equal(spec.height, 900);
  assert.equal(spec.cards.length, 2);

  const [receipt, scorecard] = spec.cards;
  assert.equal(receipt.targetTweetIndex, 1);
  assert.equal(receipt.mode, "interval");
  assert.equal(scorecard.targetTweetIndex, 3);

  const receiptHtml = renderReceiptCardHtml(receipt);
  assert.match(receiptHtml, /1600px/);
  assert.match(receiptHtml, /900px/);
  assert.match(receiptHtml, /0\.29 \(0\.07, 0\.68\)/);
  assert.match(receiptHtml, /0\.29 \(0\.17, 0\.41\)/);
  assert.match(receiptHtml, /pubbug\.org/i);
  assert.match(receiptHtml, /not yet double-checked/i);

  const scorecardHtml = renderScorecardHtml(scorecard);
  assert.match(scorecardHtml, /Original authors NOT involved/);
  assert.match(scorecardHtml, /Same authors&#39; other open-access papers/);
  assert.match(scorecardHtml, /pubbug\.org/i);
  assert.match(scorecardHtml, /not yet double-checked/i);
});

test("exportTweetInfographics writes HTML, manifest, PNGs (when browser present), and stages browser_sandbox/uploads", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "ayp-info-test-"));
  const outDir = join(tmp, "infographics");
  const stageDir = join(tmp, "browser_sandbox", "uploads");
  try {
    const browserBin = await findHeadlessBrowser();
    const res = await exportTweetInfographics(DEMO_MANIFEST, outDir, {
      renderPng: Boolean(browserBin),
      stageUploadsDir: stageDir,
    });

    assert.equal(res.cards.length, 2);
    assert.equal(res.leaveLastTweetImageFreeForPubBugCard, true);
    const mfRaw = JSON.parse(await readFile(res.manifestPath, "utf8"));
    assert.equal(mfRaw.cards.length, 2);
    assert.ok(mfRaw.qcChecklist.length >= 4);

    for (const card of res.cards) {
      const htmlStat = await stat(card.htmlPath);
      assert.ok(htmlStat.size > 500);
      assert.match(card.altText, /pubbug\.org/i);
      if (browserBin) {
        assert.equal(card.pngRendered, true, `PNG failed to render: ${card.pngError}`);
        const pngStat = await stat(card.pngPath);
        assert.ok(pngStat.size > 5000, `PNG unexpectedly small: ${pngStat.size}`);
        const stagedStat = await stat(card.stagedUploadPath);
        assert.equal(stagedStat.size, pngStat.size);
        assert.equal(card.stagedUploadFilename, card.filename);
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
