import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildInfographicSpec,
  exportTweetInfographics,
  findHeadlessBrowser,
  parseInterval,
  renderPdfReceiptsCardHtml,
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

// Minimal 1x1 white PNG for deterministic offline imagePath embedding tests
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

test("buildInfographicSpec and renderPdfReceiptsCardHtml support paired PDF excerpts, split-table stacks, and highlight overlays", () => {
  const dataUri = `data:image/png;base64,${TINY_PNG_BASE64}`;
  const pdfReceiptsOverride = {
    headline: "Direct screenshots from published open-access PDFs",
    subline: "Three verified examples (pubbug.org/records/2045–2054)",
    panels: [
      {
        title: '1. Text says "mostly male" — Table 1 shows 57.6% female',
        meta: "JCDD 2025 · #2045",
        shots: [
          {
            imageDataUri: dataUri,
            highlights: [{ left: 45, top: 27.5, width: 16.5, height: 23, tone: "amber" }],
          },
          {
            dividerText: "▼ One page later in the same PDF (page 6) ▼",
            imageDataUri: dataUri,
            highlights: [{ left: 2, top: 5, width: 95.5, height: 21, tone: "red" }],
          },
        ],
        calloutLead: "Text on p. 6",
        callout: "says predominantly male, while Table 1 reports 19/33 (57.6%) female.",
      },
      {
        title: "2. Identical 95% interval copied across rows",
        meta: "JCDD 2025 · #2046",
        shots: [{ imageDataUri: dataUri, highlights: [{ left: 50, top: 40, width: 30, height: 30, tone: "red" }] }],
        callout: "Both rows print 0.974–1.038 despite different point estimates.",
      },
      {
        title: "3. Identical row rates (~48%), yet printed p < 0.001",
        meta: "SMJ 2024 · #2053",
        shots: [
          {
            kind: "split-table",
            separatorText: "• • •",
            headerImageDataUri: dataUri,
            rowImageDataUri: dataUri,
            highlights: [{ left: 0.4, top: 4, width: 99, height: 90, tone: "red", target: "row" }],
          },
        ],
        callout: "Exact chi-square p = 0.985, not <0.001.",
        calloutTone: "red",
      },
    ],
    qcNumbers: ["57.6%", "0.974–1.038", "p = 0.985"],
  };

  const spec = buildInfographicSpec(DEMO_MANIFEST, { pdfReceiptsOverride });
  assert.equal(spec.cards.length, 3);
  const [receipt, pdfReceipts, scorecard] = spec.cards;
  assert.equal(receipt.kind, "receipt");
  assert.equal(receipt.targetTweetIndex, 1);
  assert.equal(pdfReceipts.kind, "pdf_receipts");
  assert.equal(pdfReceipts.targetTweetIndex, 2);
  assert.equal(pdfReceipts.filename, "tweet2_pdf_receipts.png");
  assert.equal(scorecard.kind, "scorecard");
  assert.equal(scorecard.targetTweetIndex, 3);

  const html = renderPdfReceiptsCardHtml(pdfReceipts);
  assert.match(html, /1600px/);
  assert.match(html, /900px/);
  assert.match(html, /PUBBUG · PUBLISHED PDF EXCERPTS/);
  assert.match(html, /One page later in the same PDF \(page 6\)/);
  assert.match(html, /split-table-stack/);
  assert.match(html, /split-table-sep/);
  assert.match(html, /class="hl"/);
  assert.match(html, /class="hl-red"/);
  assert.match(html, /<strong>Text on p\. 6<\/strong>/);
  assert.match(html, /pubbug\.org/i);
  assert.match(html, /not yet double-checked/i);
});

test("exportTweetInfographics embeds local imagePath crops into tweet2_pdf_receipts.html and renders 3 PNGs", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "ayp-pdf-receipts-test-"));
  const outDir = join(tmp, "infographics");
  const stageDir = join(tmp, "browser_sandbox", "uploads");
  const sampleCropPath = join(tmp, "sample_crop.png");
  try {
    await writeFile(sampleCropPath, Buffer.from(TINY_PNG_BASE64, "base64"));
    const browserBin = await findHeadlessBrowser();
    const res = await exportTweetInfographics(DEMO_MANIFEST, outDir, {
      renderPng: Boolean(browserBin),
      stageUploadsDir: stageDir,
      pdfReceiptsOverride: {
        headline: "Direct screenshot from the published PDF",
        panels: [
          {
            title: "Text contradicts Table 1",
            meta: "Demo 2025 · #1",
            shots: [{ imagePath: sampleCropPath, highlights: [{ left: 10, top: 10, width: 80, height: 20, tone: "sky" }] }],
            callout: "Printed table directly contradicts prose summary.",
          },
        ],
      },
    });

    assert.equal(res.cards.length, 3);
    const pdfCard = res.cards.find((c) => c.kind === "pdf_receipts");
    assert.ok(pdfCard);
    assert.equal(pdfCard.targetTweetIndex, 2);
    assert.equal(pdfCard.filename, "tweet2_pdf_receipts.png");

    const html = await readFile(pdfCard.htmlPath, "utf8");
    assert.match(html, /data:image\/png;base64,/);
    assert.match(html, /grid one-col/);
    assert.match(html, /class="hl-sky"/);

    const mfRaw = JSON.parse(await readFile(res.manifestPath, "utf8"));
    assert.equal(mfRaw.cards.length, 3);
    assert.ok(mfRaw.qcChecklist.some((item) => /PDF receipt crops/i.test(item)));

    if (browserBin) {
      assert.equal(pdfCard.pngRendered, true, `PDF receipts PNG failed: ${pdfCard.pngError}`);
      const pngStat = await stat(pdfCard.pngPath);
      assert.ok(pngStat.size > 5000);
      const stagedStat = await stat(pdfCard.stagedUploadPath);
      assert.equal(stagedStat.size, pngStat.size);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
