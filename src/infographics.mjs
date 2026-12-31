import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { computeCohortAnalytics } from "./analytics.mjs";
import { redactOutboundText } from "./pubbug-handoff.mjs";

const execFileAsync = promisify(execFile);

export const INFOGRAPHIC_WIDTH = 1600;
export const INFOGRAPHIC_HEIGHT = 900;

const PLAIN_HEADLINES = {
  statcheck: "Reported p-value does not match the test statistic",
  clinical_ci_p: "Reported number falls outside its own error bar",
  grim: "Reported average is mathematically impossible for this sample size",
  ml_metrics: "Reported accuracy falls outside sensitivity and specificity",
  corr_matrix: "Correlation table is mathematically impossible",
  impossible_metric_bound: "Reported statistical value is mathematically impossible",
  duplicate_numeric_row: "Identical numbers appear copy-pasted across different rows",
  table_arithmetic_check: "Table differences do not match the printed numbers",
  manual_prose_sign_check: "Result is described backwards in the text",
};

const SEV_ORDER = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };

function escHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function truncateText(s, maxLen) {
  const clean = String(s || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Parse a printed or recomputed interval string like "(0.07, 0.68)", "[0.17, 0.41]",
 * "0.07–0.68", or "0.29 (0.07, 0.68)" into numeric { point, low, high }.
 */
export function parseInterval(text) {
  const raw = String(text || "").replace(/[−–—]/g, "-").trim();
  if (!raw) return null;

  // Match optional leading point estimate followed by parenthesized/bracketed [low, high] or (low - high)
  const withPoint = raw.match(
    /(-?\d+(?:\.\d+)?)\s*[\[(]\s*(-?\d+(?:\.\d+)?)\s*(?:,|to|-)\s*(-?\d+(?:\.\d+)?)\s*[\])]/i,
  );
  if (withPoint) {
    const point = Number(withPoint[1]);
    const a = Number(withPoint[2]);
    const b = Number(withPoint[3]);
    if (Number.isFinite(point) && Number.isFinite(a) && Number.isFinite(b)) {
      return { point, low: Math.min(a, b), high: Math.max(a, b), inverted: a > b };
    }
  }

  // Match bare interval "(0.07, 0.68)" or "0.17 - 0.41"
  const bare = raw.match(
    /^[\[(]?\s*(-?\d+(?:\.\d+)?)\s*(?:,|\s+to\s+|\s*-\s*)\s*(-?\d+(?:\.\d+)?)\s*[\])]?$/i,
  );
  if (bare) {
    const a = Number(bare[1]);
    const b = Number(bare[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      return { point: null, low: Math.min(a, b), high: Math.max(a, b), inverted: a > b };
    }
  }

  return null;
}

function pickTopVerifiedPaper(works) {
  const candidates = [];
  for (const w of works || []) {
    const status = String(w.reviewStatus || w.audit_status || "").toLowerCase();
    const isVerified = status === "verified_discrepancy" || status === "published" || status === "verified" || status === "tp";
    if (!isVerified) continue;
    const findings = (Array.isArray(w.findings) ? w.findings : [])
      .filter((f) => f.verified !== false)
      .sort((a, b) => (SEV_ORDER[String(b.severity || "").toUpperCase()] || 0) - (SEV_ORDER[String(a.severity || "").toUpperCase()] || 0));
    if (findings.length === 0) continue;
    candidates.push({ work: w, finding: findings[0] });
  }
  candidates.sort(
    (a, b) =>
      (SEV_ORDER[String(b.finding.severity || "").toUpperCase()] || 0) -
        (SEV_ORDER[String(a.finding.severity || "").toUpperCase()] || 0) ||
      (b.work.year || 0) - (a.work.year || 0),
  );
  return candidates[0] || null;
}

/**
 * Build deterministic, plain-English infographic card specifications from a manifest
 * (with optional receiptOverride / pdfReceiptsOverride / scorecardOverride for multi-seed campaigns).
 */
export function buildInfographicSpec(
  manifest,
  { receiptOverride = null, pdfReceiptsOverride = null, scorecardOverride = null } = {},
) {
  const stats = computeCohortAnalytics(manifest);
  const works = (manifest.works || []).filter((w) => w.tier !== "excluded_homonym");
  const seedWorks = works.filter((w) => w.tier === "seed");
  const tier1Works = works.filter((w) => w.tier === "tier1");
  const tier2Works = works.filter((w) => w.tier === "tier2");

  const topSeed = pickTopVerifiedPaper(seedWorks);
  const topT1 = pickTopVerifiedPaper(tier1Works);
  const topT2 = pickTopVerifiedPaper(tier2Works);
  const hero = topSeed || topT1 || topT2;

  const publishedUrl = works.find((w) => w.publishedUrl || w.pubbug_url)?.publishedUrl || "";
  const footerCaveat = publishedUrl
    ? `Checked with pubbug.org · First-pass AI check (not yet double-checked by other models) · ${publishedUrl}`
    : "Checked with pubbug.org · First-pass AI check — not yet double-checked by humans or other models";

  // 1. Receipt Card (Tweet 1/4)
  let receiptCard;
  if (receiptOverride) {
    receiptCard = {
      kind: "receipt",
      targetTweetIndex: receiptOverride.targetTweetIndex ?? 1,
      filename: receiptOverride.filename || "tweet1_receipt.png",
      badgeLeft: receiptOverride.badgeLeft || "PUBBUG · FIRST-PASS MATH CHECK",
      badgeRight: receiptOverride.badgeRight || "NOT YET DOUBLE-CHECKED",
      headline: receiptOverride.headline,
      subline: receiptOverride.subline,
      mode: receiptOverride.mode || "comparison",
      printedLabel: receiptOverride.printedLabel || "Printed in paper",
      printedValue: receiptOverride.printedValue || "",
      printedNote: receiptOverride.printedNote || "",
      recomputedLabel: receiptOverride.recomputedLabel || "Recomputed from data",
      recomputedValue: receiptOverride.recomputedValue || "",
      recomputedNote: receiptOverride.recomputedNote || "",
      referenceRow: receiptOverride.referenceRow || null,
      intervalPlot: receiptOverride.intervalPlot || null,
      takeaway: receiptOverride.takeaway || "",
      footer: receiptOverride.footer || footerCaveat,
      altText: receiptOverride.altText || "",
      qcNumbers: receiptOverride.qcNumbers || [],
    };
  } else if (hero) {
    const det = String(hero.finding.detector || "").toLowerCase();
    const headline =
      PLAIN_HEADLINES[det] ||
      truncateText(redactOutboundText(hero.finding.label || "Math or table discrepancy found"), 74);
    const venueYear = [hero.work.venue, hero.work.year].filter(Boolean).join(", ");
    const loc = hero.finding.page ? `p. ${hero.finding.page}` : "";
    const subline = [venueYear, loc, hero.work.doi ? `doi:${hero.work.doi}` : ""].filter(Boolean).join(" · ");
    const printedValue = redactOutboundText(String(hero.finding.reported || "Flagged value"));
    const recomputedValue = redactOutboundText(String(hero.finding.computed || "Expected range"));
    const repIv = parseInterval(printedValue);
    const compIv = parseInterval(recomputedValue);
    const isInterval = Boolean(repIv && compIv);
    const takeaway = truncateText(
      redactOutboundText(
        hero.finding.plainExplanation ||
          hero.finding.label ||
          "The number printed in the paper does not match the recomputed value from the reported statistics.",
      ),
      150,
    );

    receiptCard = {
      kind: "receipt",
      targetTweetIndex: 1,
      filename: "tweet1_receipt.png",
      badgeLeft: "PUBBUG · FIRST-PASS MATH CHECK",
      badgeRight: "NOT YET DOUBLE-CHECKED",
      headline,
      subline: subline || redactOutboundText(manifest.title || "Audited study"),
      mode: isInterval ? "interval" : "comparison",
      printedLabel: "Printed in paper",
      printedValue,
      printedNote: hero.work.tier === "tier2" ? "Found in a separate co-author paper (original authors not involved)" : "",
      recomputedLabel: "Recomputed from data",
      recomputedValue,
      recomputedNote: "",
      referenceRow: null,
      intervalPlot: isInterval
        ? {
            axisLabel: "Reported vs. recomputed range",
            rows: [
              { label: "Printed in paper", ...repIv, display: printedValue, tone: "printed" },
              { label: "Recomputed from data", ...compIv, display: recomputedValue, tone: "recomputed" },
            ],
          }
        : null,
      takeaway,
      footer: footerCaveat,
      altText: truncateText(
        `Summary card from pubbug.org showing a math discrepancy in ${hero.work.doi || manifest.title}: ${headline}. Printed: ${printedValue}. Recomputed: ${recomputedValue}. First-pass AI check, not yet double-checked by humans or other models.`,
        900,
      ),
      qcNumbers: [printedValue, recomputedValue, hero.work.doi].filter(Boolean),
    };
  } else {
    const audited = stats.overall.auditedCount;
    receiptCard = {
      kind: "receipt",
      targetTweetIndex: 1,
      filename: "tweet1_receipt.png",
      badgeLeft: "PUBBUG · FIRST-PASS MATH CHECK",
      badgeRight: "NOT YET DOUBLE-CHECKED",
      headline: `0 verified math or table errors across ${audited} checked paper(s)`,
      subline: redactOutboundText(manifest.title || manifest.seed?.doi || "Open-access audit"),
      mode: "comparison",
      printedLabel: "Open-access papers checked",
      printedValue: String(audited),
      printedNote: `${stats.overall.totalWorks} disambiguated DOIs screened`,
      recomputedLabel: "Verified math/table errors",
      recomputedValue: "0",
      recomputedNote: "Paywalled papers were not checked",
      referenceRow: null,
      intervalPlot: null,
      takeaway: "No verified arithmetic or table errors were found in the open-access full texts checked.",
      footer: footerCaveat,
      altText: truncateText(
        `Summary card from pubbug.org for ${manifest.title}: ${audited} open-access papers checked with 0 verified math or table errors. First-pass AI check, not yet double-checked by humans or other models.`,
        900,
      ),
      qcNumbers: [String(audited), String(stats.overall.totalWorks)],
    };
  }

  // 2. Optional Direct VoR PDF Screenshot "Receipts" Card (Tweet 2/4 when applicable)
  const pdfSpec = pdfReceiptsOverride || manifest?.pdfReceipts || null;
  let pdfReceiptsCard = null;
  if (pdfSpec && Array.isArray(pdfSpec.panels) && pdfSpec.panels.length > 0) {
    const panelSummaries = pdfSpec.panels
      .map((p) => [p.title, p.meta ? `(${p.meta})` : "", p.callout].filter(Boolean).join(" "))
      .join(" | ");
    const defaultPdfAlt = truncateText(
      `Direct published PDF excerpts card from pubbug.org: ${pdfSpec.headline || "Published PDF screenshots"}. ${panelSummaries}. First-pass AI check, not yet double-checked by humans or other models.`,
      950,
    );
    pdfReceiptsCard = {
      kind: "pdf_receipts",
      targetTweetIndex: pdfSpec.targetTweetIndex ?? 2,
      filename: pdfSpec.filename || "tweet2_pdf_receipts.png",
      badgeLeft: pdfSpec.badgeLeft || "PUBBUG · PUBLISHED PDF EXCERPTS",
      badgeRight: pdfSpec.badgeRight || "NOT YET DOUBLE-CHECKED",
      headline: pdfSpec.headline || "Direct screenshots from the published open-access PDFs",
      subline:
        pdfSpec.subline ||
        redactOutboundText(manifest.title || "Cropped directly from the published open-access Version of Record PDFs"),
      layout: pdfSpec.layout || "auto",
      columnSplit: pdfSpec.columnSplit || "1.06fr 0.94fr",
      panels: pdfSpec.panels,
      footer:
        pdfSpec.footer ||
        "Direct screenshots cropped from published open-access PDFs · First-pass AI check (not yet double-checked)",
      altText: pdfSpec.altText || defaultPdfAlt,
      qcNumbers: pdfSpec.qcNumbers || [],
    };
  }

  // 3. Network Scorecard Card (Tweet 2/4 or 3/4)
  const seedVerifiedCount = seedWorks.filter((w) =>
    ["verified_discrepancy", "published", "verified", "tp"].includes(String(w.reviewStatus || "").toLowerCase()),
  ).length;
  const seedCleanCount = seedWorks.filter((w) => String(w.reviewStatus || "").toLowerCase() === "clean").length;
  const seedPaywalledCount = Math.max(seedWorks.length - seedVerifiedCount - seedCleanCount, 0);

  const t1Audited = tier1Works.filter((w) => String(w.reviewStatus || "unaudited").toLowerCase() !== "unaudited").length;
  const t1VerifiedCount = tier1Works.filter((w) =>
    ["verified_discrepancy", "published", "verified", "tp"].includes(String(w.reviewStatus || "").toLowerCase()),
  ).length;

  const t2Audited = tier2Works.filter((w) => String(w.reviewStatus || "unaudited").toLowerCase() !== "unaudited").length;
  const t2VerifiedCount = tier2Works.filter((w) =>
    ["verified_discrepancy", "published", "verified", "tp"].includes(String(w.reviewStatus || "").toLowerCase()),
  ).length;

  const defaultScorecard = {
    kind: "scorecard",
    targetTweetIndex: pdfReceiptsCard ? 3 : tier2Works.length > 0 ? 3 : 2,
    filename: "tweet2_scorecard.png",
    badgeLeft: "PUBBUG · AUTHOR & CO-AUTHOR NETWORK CHECK",
    badgeRight: "NOT YET DOUBLE-CHECKED",
    headline: `${stats.overall.auditedCount} open-access papers checked across the study network`,
    subline: `${stats.overall.totalWorks} disambiguated papers via OpenAlex · ${stats.excludedHomonymsCount} unrelated same-name matches excluded`,
    bands: [
      {
        title: seedWorks.length > 1 ? `Linked main studies (${seedWorks.length})` : "Linked main study",
        pill: seedVerifiedCount > 0 ? `${seedVerifiedCount} error found` : seedCleanCount > 0 ? "Clean" : "Paywalled",
        tone: seedVerifiedCount > 0 ? "amber" : "sky",
        metric: `${seedVerifiedCount} error · ${seedCleanCount} clean${seedPaywalledCount ? ` · ${seedPaywalledCount} paywalled` : ""}`,
        detail: topSeed
          ? truncateText(redactOutboundText(topSeed.finding.label || "Verified math/table error"), 95)
          : seedPaywalledCount > 0
            ? "Closed/paywalled full text not checked"
            : "No verified errors in checked seed full text",
        ratio: seedWorks.length > 0 ? seedVerifiedCount / seedWorks.length : 0,
      },
      {
        title: "Same authors' other open-access papers",
        pill: `${t1VerifiedCount} of ${t1Audited} checked`,
        tone: t1VerifiedCount > 0 ? "amber" : "sky",
        metric: `${t1VerifiedCount} with verified reporting/math errors`,
        detail: topT1
          ? truncateText(`Example: ${redactOutboundText(topT1.finding.label || "verified error")} (${topT1.work.doi})`, 95)
          : `${t1Audited} open-access papers audited (${tier1Works.length} total DOIs)`,
        ratio: t1Audited > 0 ? t1VerifiedCount / t1Audited : 0,
      },
      {
        title: "Co-authors' separate papers",
        tag: "Original authors NOT involved",
        pill: `${t2VerifiedCount} of ${t2Audited} checked`,
        tone: "indigo",
        metric: `${t2VerifiedCount} with verified math/table errors`,
        detail: topT2
          ? truncateText(`Example: ${redactOutboundText(topT2.finding.label || "verified error")} (${topT2.work.doi})`, 95)
          : `${t2Audited} open-access papers audited (${tier2Works.length} total DOIs)`,
        ratio: t2Audited > 0 ? t2VerifiedCount / t2Audited : 0,
      },
    ],
    footer: "Checked with pubbug.org · Disambiguated via OpenAlex · First-pass AI check (not yet double-checked)",
    altText: truncateText(
      `Network scorecard from pubbug.org showing ${stats.overall.auditedCount} open-access papers checked. Linked main studies: ${seedVerifiedCount} error, ${seedCleanCount} clean, ${seedPaywalledCount} paywalled. Same authors' other papers: ${t1VerifiedCount} of ${t1Audited} checked had errors. Co-authors' separate papers (original authors not involved): ${t2VerifiedCount} of ${t2Audited} checked had errors. First-pass AI check, not yet double-checked.`,
      900,
    ),
    qcNumbers: [
      String(stats.overall.auditedCount),
      String(stats.overall.totalWorks),
      `${t1VerifiedCount}/${t1Audited}`,
      `${t2VerifiedCount}/${t2Audited}`,
    ],
  };

  const scorecardCard = scorecardOverride
    ? { ...defaultScorecard, ...scorecardOverride, kind: "scorecard" }
    : defaultScorecard;

  const cards = pdfReceiptsCard ? [receiptCard, pdfReceiptsCard, scorecardCard] : [receiptCard, scorecardCard];

  return {
    width: INFOGRAPHIC_WIDTH,
    height: INFOGRAPHIC_HEIGHT,
    cards,
  };
}

function renderIntervalSvg(plot) {
  const rows = plot?.rows || [];
  if (!rows.length) return "";
  const vals = [];
  for (const r of rows) {
    if (Number.isFinite(r.low)) vals.push(r.low);
    if (Number.isFinite(r.high)) vals.push(r.high);
    if (Number.isFinite(r.point)) vals.push(r.point);
  }
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const span = Math.max(maxVal - minVal, 0.1);
  const padMin = Math.floor((minVal - span * 0.15) * 10) / 10;
  const padMax = Math.ceil((maxVal + span * 0.15) * 10) / 10;
  const range = Math.max(padMax - padMin, 0.1);

  const svgW = 1440;
  const labelW = 410;
  const rightPad = 320;
  const plotLeft = labelW;
  const plotRight = svgW - rightPad;
  const plotW = plotRight - plotLeft;
  const rowH = rows.length <= 2 ? 112 : 92;
  const topPad = 36;
  const svgH = topPad + rows.length * rowH + 66;
  const xOf = (v) => plotLeft + ((v - padMin) / range) * plotW;

  const tickCount = 5;
  const ticks = [];
  for (let i = 0; i <= tickCount; i++) {
    const v = padMin + (range * i) / tickCount;
    ticks.push({ v, x: xOf(v), text: Number(v.toFixed(2)).toString() });
  }

  const toneColors = {
    reference: { bar: "#64748b", fill: "#94a3b8", text: "#cbd5e1", badgeBg: "#334155" },
    printed: { bar: "#f59e0b", fill: "#fbbf24", text: "#fde68a", badgeBg: "#451a03" },
    recomputed: { bar: "#38bdf8", fill: "#7dd3fc", text: "#bae6fd", badgeBg: "#082f49" },
  };

  const gridLines = ticks
    .map(
      (t) =>
        `<line x1="${t.x.toFixed(1)}" y1="${topPad - 10}" x2="${t.x.toFixed(1)}" y2="${svgH - 48}" stroke="#334155" stroke-width="1.5" stroke-dasharray="4 6"/>` +
        `<text x="${t.x.toFixed(1)}" y="${svgH - 18}" text-anchor="middle" fill="#94a3b8" font-size="20" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escHtml(t.text)}</text>`,
    )
    .join("");

  const rowEls = rows
    .map((r, idx) => {
      const cy = topPad + idx * rowH + rowH / 2;
      const c = toneColors[r.tone] || toneColors.recomputed;
      const x1 = xOf(r.low);
      const x2 = xOf(r.high);
      const barW = Math.max(x2 - x1, 6);
      const pt = Number.isFinite(r.point)
        ? `<circle cx="${xOf(r.point).toFixed(1)}" cy="${cy}" r="11" fill="${c.fill}" stroke="#0f172a" stroke-width="3"/>`
        : "";
      const sub = r.sublabel
        ? `<text x="20" y="${cy + 26}" fill="#94a3b8" font-size="19" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">${escHtml(r.sublabel)}</text>`
        : "";
      return `
        <rect x="0" y="${cy - rowH / 2 + 6}" width="${svgW}" height="${rowH - 12}" rx="14" fill="${r.tone === "printed" ? "rgba(245,158,11,0.09)" : r.tone === "recomputed" ? "rgba(56,189,248,0.09)" : "rgba(148,163,184,0.06)"}"/>
        <text x="20" y="${r.sublabel ? cy - 2 : cy + 7}" fill="${r.tone === "reference" ? "#cbd5e1" : "#f8fafc"}" font-size="24" font-weight="700" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">${escHtml(r.label)}</text>
        ${sub}
        <line x1="${x1.toFixed(1)}" y1="${cy}" x2="${(x1 + barW).toFixed(1)}" y2="${cy}" stroke="${c.bar}" stroke-width="10" stroke-linecap="round"/>
        <line x1="${x1.toFixed(1)}" y1="${cy - 14}" x2="${x1.toFixed(1)}" y2="${cy + 14}" stroke="${c.bar}" stroke-width="4" stroke-linecap="round"/>
        <line x1="${(x1 + barW).toFixed(1)}" y1="${cy - 14}" x2="${(x1 + barW).toFixed(1)}" y2="${cy + 14}" stroke="${c.bar}" stroke-width="4" stroke-linecap="round"/>
        ${pt}
        <text x="${svgW - 22}" y="${cy + 8}" text-anchor="end" fill="${c.text}" font-size="24" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escHtml(r.display)}</text>
      `;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" style="display:block;width:100%;height:auto;">
    ${gridLines}
    ${rowEls}
  </svg>`;
}

/**
 * Render Card 1 (Plain-English "Receipt" Card) as a self-contained 1600x900 HTML document.
 */
export function renderReceiptCardHtml(card) {
  const bodyHtml =
    card.mode === "interval" && card.intervalPlot
      ? `<div class="panel plot-panel">
          <div class="plot-caption">${escHtml(card.intervalPlot.axisLabel || "Printed vs. recomputed error bar")}</div>
          ${renderIntervalSvg(card.intervalPlot)}
        </div>`
      : `<div class="compare-grid">
          <div class="compare-box printed">
            <div class="box-kicker">${escHtml(card.printedLabel)}</div>
            <div class="box-value">${escHtml(card.printedValue)}</div>
            ${card.printedNote ? `<div class="box-note">${escHtml(card.printedNote)}</div>` : ""}
          </div>
          <div class="arrow">→</div>
          <div class="compare-box recomputed">
            <div class="box-kicker">${escHtml(card.recomputedLabel)}</div>
            <div class="box-value">${escHtml(card.recomputedValue)}</div>
            ${card.recomputedNote ? `<div class="box-note">${escHtml(card.recomputedNote)}</div>` : ""}
          </div>
        </div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1600px; height: 900px; overflow: hidden; background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  .frame { width: 1600px; height: 900px; padding: 52px 64px 44px; display: flex; flex-direction: column; justify-content: space-between; background: radial-gradient(circle at 88% 12%, rgba(56,189,248,0.12), transparent 42%), #0f172a; }
  .top-bar { display: flex; align-items: center; justify-content: space-between; }
  .pill { font-size: 18px; font-weight: 700; letter-spacing: 0.08em; padding: 9px 18px; border-radius: 999px; }
  .pill-brand { background: rgba(56,189,248,0.14); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.35); }
  .pill-caveat { background: rgba(245,158,11,0.14); color: #fcd34d; border: 1px solid rgba(245,158,11,0.35); }
  .hero { margin-top: 22px; }
  h1 { font-size: 48px; line-height: 1.16; font-weight: 800; letter-spacing: -0.02em; color: #f8fafc; }
  .subline { margin-top: 12px; font-size: 22px; color: #94a3b8; font-weight: 500; }
  .main { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 22px; margin: 20px 0; }
  .panel { background: #1e293b; border: 1px solid #334155; border-radius: 22px; padding: 26px 28px; }
  .plot-caption { font-size: 19px; font-weight: 600; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 10px; }
  .compare-grid { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 28px; }
  .compare-box { background: #1e293b; border-radius: 22px; padding: 36px 34px; min-height: 260px; display: flex; flex-direction: column; justify-content: center; }
  .compare-box.printed { border: 2px solid rgba(245,158,11,0.55); background: linear-gradient(180deg, rgba(245,158,11,0.09), #1e293b 70%); }
  .compare-box.recomputed { border: 2px solid rgba(56,189,248,0.55); background: linear-gradient(180deg, rgba(56,189,248,0.09), #1e293b 70%); }
  .box-kicker { font-size: 21px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #cbd5e1; margin-bottom: 16px; }
  .printed .box-value { font-size: 54px; font-weight: 800; color: #fcd34d; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; line-height: 1.15; }
  .recomputed .box-value { font-size: 54px; font-weight: 800; color: #7dd3fc; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; line-height: 1.15; }
  .box-note { margin-top: 14px; font-size: 21px; color: #94a3b8; line-height: 1.35; }
  .arrow { font-size: 46px; font-weight: 700; color: #64748b; }
  .takeaway { background: rgba(30,41,59,0.75); border-left: 5px solid #38bdf8; border-radius: 12px; padding: 18px 24px; font-size: 24px; line-height: 1.38; color: #e2e8f0; }
  .footer { display: flex; align-items: center; justify-content: space-between; border-top: 1px solid #334155; padding-top: 18px; font-size: 19px; color: #94a3b8; }
  .footer strong { color: #e2e8f0; }
</style>
</head>
<body>
  <div class="frame">
    <div>
      <div class="top-bar">
        <span class="pill pill-brand">${escHtml(card.badgeLeft)}</span>
        <span class="pill pill-caveat">${escHtml(card.badgeRight)}</span>
      </div>
      <div class="hero">
        <h1>${escHtml(card.headline)}</h1>
        <div class="subline">${escHtml(card.subline)}</div>
      </div>
    </div>
    <div class="main">
      ${bodyHtml}
      ${card.takeaway ? `<div class="takeaway">${escHtml(card.takeaway)}</div>` : ""}
    </div>
    <div class="footer">
      <span>${escHtml(card.footer)}</span>
      <strong>pubbug.org</strong>
    </div>
  </div>
</body>
</html>`;
}

function renderHighlightBoxes(highlights, targetFilter = null) {
  return (highlights || [])
    .filter((h) => {
      if (!targetFilter) return true;
      const t = h.target || "row";
      return t === targetFilter || t === "all";
    })
    .map((h) => {
      const tone = String(h.tone || "amber").toLowerCase();
      const cls = tone === "red" ? "hl-red" : tone === "sky" ? "hl-sky" : "hl";
      const left = Number(h.left);
      const top = Number(h.top);
      const width = Number(h.width);
      const height = Number(h.height);
      if (![left, top, width, height].every(Number.isFinite)) return "";
      return `<div class="${cls}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%;"></div>`;
    })
    .join("");
}

function renderPdfShotHtml(shot) {
  const dividerHtml = shot.dividerText ? `<div class="vs-badge">${escHtml(shot.dividerText)}</div>` : "";
  const imgStyle = shot.maxHeight ? ` style="max-height:${escHtml(shot.maxHeight)};width:auto;max-width:100%;margin:0 auto;"` : "";

  if (shot.kind === "split-table") {
    const hdrUri = shot.headerImageDataUri || "";
    const rowUri = shot.rowImageDataUri || "";
    const sepText = shot.separatorText || "• • •";
    const hdrHighlights = renderHighlightBoxes(shot.highlights, "header");
    const rowHighlights = renderHighlightBoxes(shot.highlights, "row");
    return `${dividerHtml}
      <div class="split-table-stack">
        <div class="shot-layer">
          ${hdrUri ? `<img src="${escHtml(hdrUri)}" alt="${escHtml(shot.headerAlt || "Table header excerpt")}"${imgStyle} />` : ""}
          ${hdrHighlights}
        </div>
        <div class="split-table-sep">${escHtml(sepText)}</div>
        <div class="shot-layer">
          ${rowUri ? `<img src="${escHtml(rowUri)}" alt="${escHtml(shot.rowAlt || "Table row excerpt")}"${imgStyle} />` : ""}
          ${rowHighlights}
        </div>
      </div>`;
  }

  const uri = shot.imageDataUri || "";
  const hlHtml = renderHighlightBoxes(shot.highlights);
  return `${dividerHtml}
    <div class="shot-wrap">
      <div class="shot-layer">
        ${uri ? `<img src="${escHtml(uri)}" alt="${escHtml(shot.alt || "Published PDF excerpt")}"${imgStyle} />` : ""}
        ${hlHtml}
      </div>
    </div>`;
}

function renderPdfPanelHtml(panel, defaultGrow = false) {
  const growCls = panel.grow ?? defaultGrow ? " grow" : "";
  const tone = String(panel.calloutTone || "amber").toLowerCase();
  const calloutCls = tone === "red" ? "callout callout-red" : tone === "sky" ? "callout callout-sky" : "callout";
  const shotsHtml = (panel.shots || []).map(renderPdfShotHtml).join("\n");
  let calloutHtml = "";
  if (panel.callout || panel.calloutLead) {
    const lead = panel.calloutLead ? `<strong>${escHtml(panel.calloutLead)}</strong>` : "";
    const sep = panel.calloutLead && panel.callout ? " " : "";
    calloutHtml = `<div class="${calloutCls}">${lead}${sep}${escHtml(panel.callout || "")}</div>`;
  }
  return `
    <div class="card${growCls}">
      <div class="card-hdr">
        <div class="card-title">${escHtml(panel.title || "")}</div>
        ${panel.meta ? `<div class="card-meta">${escHtml(panel.meta)}</div>` : ""}
      </div>
      ${shotsHtml}
      ${calloutHtml}
    </div>`;
}

/**
 * Render Optional Card (Direct VoR PDF Screenshot "Receipts" Card) as a self-contained 1600x900 HTML document.
 * Supports 1-panel, 2-panel, and 3-panel layouts, paired comparison excerpts with divider badges,
 * split-table header+row stacks, and percentage-positioned amber/red/sky highlight overlays.
 */
export function renderPdfReceiptsCardHtml(card) {
  const panels = Array.isArray(card.panels) ? card.panels : [];
  const requestedLayout = String(card.layout || "auto").toLowerCase();
  const useOneCol = requestedLayout === "one-column" || (requestedLayout === "auto" && panels.length <= 1);

  let gridHtml = "";
  if (useOneCol) {
    const body = panels.map((p) => renderPdfPanelHtml(p, true)).join("\n");
    gridHtml = `<div class="grid one-col"><div class="col">${body}</div></div>`;
  } else {
    const hasExplicitCols = panels.some((p) => p.column === "left" || p.column === "right");
    const leftPanels = [];
    const rightPanels = [];
    if (hasExplicitCols) {
      for (const p of panels) {
        if (p.column === "right") rightPanels.push(p);
        else leftPanels.push(p);
      }
    } else if (panels.length === 2) {
      leftPanels.push(panels[0]);
      rightPanels.push(panels[1]);
    } else {
      leftPanels.push(panels[0]);
      rightPanels.push(...panels.slice(1));
    }
    const leftHtml = leftPanels.map((p) => renderPdfPanelHtml(p, leftPanels.length === 1)).join("\n");
    const rightHtml = rightPanels.map((p) => renderPdfPanelHtml(p, rightPanels.length === 1)).join("\n");
    const colsStyle = card.columnSplit ? ` style="grid-template-columns:${escHtml(card.columnSplit)};"` : "";
    gridHtml = `<div class="grid"${colsStyle}>
      <div class="col">${leftHtml}</div>
      <div class="col">${rightHtml}</div>
    </div>`;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1600px; height: 900px; overflow: hidden; background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  .frame { width: 1600px; height: 900px; padding: 36px 48px 32px; display: flex; flex-direction: column; justify-content: space-between; background: radial-gradient(circle at 86% 12%, rgba(56,189,248,0.12), transparent 42%), #0f172a; }
  .top-bar { display: flex; align-items: center; justify-content: space-between; }
  .pill { font-size: 16px; font-weight: 700; letter-spacing: 0.08em; padding: 7px 16px; border-radius: 999px; }
  .pill-brand { background: rgba(56,189,248,0.14); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.35); }
  .pill-caveat { background: rgba(245,158,11,0.14); color: #fcd34d; border: 1px solid rgba(245,158,11,0.35); }
  h1 { margin-top: 12px; font-size: 38px; line-height: 1.15; font-weight: 800; letter-spacing: -0.02em; }
  .subline { margin-top: 6px; font-size: 18px; color: #94a3b8; font-weight: 500; }
  .grid { flex: 1; display: grid; grid-template-columns: 1.06fr 0.94fr; gap: 22px; margin: 16px 0 14px; min-height: 0; }
  .grid.one-col { grid-template-columns: 1fr; }
  .col { display: flex; flex-direction: column; gap: 16px; min-height: 0; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 18px; padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; min-height: 0; }
  .card.grow { flex: 1; justify-content: space-between; }
  .card-hdr { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .card-title { font-size: 19px; font-weight: 700; color: #f8fafc; }
  .card-meta { font-size: 14px; font-weight: 600; color: #7dd3fc; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; }
  .shot-wrap { position: relative; background: #ffffff; border-radius: 10px; overflow: hidden; border: 2px solid #475569; padding: 4px 6px; }
  .shot-wrap img { display: block; width: 100%; height: auto; }
  .shot-layer { position: relative; }
  .hl { position: absolute; border: 3px solid #f59e0b; background: rgba(245,158,11,0.16); border-radius: 4px; pointer-events: none; }
  .hl-red { position: absolute; border: 3px solid #ef4444; background: rgba(239,68,68,0.14); border-radius: 4px; pointer-events: none; }
  .hl-sky { position: absolute; border: 3px solid #38bdf8; background: rgba(56,189,248,0.15); border-radius: 4px; pointer-events: none; }
  .callout { font-size: 15px; line-height: 1.35; color: #e2e8f0; background: rgba(15,23,42,0.7); border-left: 4px solid #f59e0b; padding: 8px 12px; border-radius: 0 8px 8px 0; }
  .callout.callout-red { border-left-color: #ef4444; }
  .callout.callout-sky { border-left-color: #38bdf8; }
  .callout strong { color: #fde68a; }
  .vs-badge { text-align: center; font-size: 13px; font-weight: 800; letter-spacing: 0.08em; color: #fcd34d; text-transform: uppercase; margin: -2px 0; }
  .split-table-stack { display: flex; flex-direction: column; background: #ffffff; border-radius: 10px; overflow: hidden; border: 2px solid #475569; padding: 4px 6px; }
  .split-table-stack img { display: block; width: 100%; height: auto; }
  .split-table-sep { height: 14px; background: #f8fafc; border-top: 1px dashed #94a3b8; border-bottom: 1px dashed #94a3b8; display: flex; align-items: center; justify-content: center; color: #64748b; font-size: 11px; font-weight: 700; letter-spacing: 0.2em; margin: 2px 0; }
  .footer { display: flex; align-items: center; justify-content: space-between; border-top: 1px solid #334155; padding-top: 12px; font-size: 16px; color: #94a3b8; }
  .footer-brand { font-weight: 700; color: #f8fafc; }
</style>
</head>
<body>
  <div class="frame">
    <div>
      <div class="top-bar">
        <span class="pill pill-brand">${escHtml(card.badgeLeft)}</span>
        <span class="pill pill-caveat">${escHtml(card.badgeRight)}</span>
      </div>
      <h1>${escHtml(card.headline)}</h1>
      <div class="subline">${escHtml(card.subline)}</div>
    </div>
    ${gridHtml}
    <div class="footer">
      <span>${escHtml(card.footer)}</span>
      <span class="footer-brand">pubbug.org</span>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Render Card 2 (Plain-English "Network Scorecard" Card) as a self-contained 1600x900 HTML document.
 */
export function renderScorecardHtml(card) {
  const tonePalette = {
    amber: { border: "rgba(245,158,11,0.5)", pillBg: "rgba(245,158,11,0.16)", pillText: "#fcd34d", fill: "#f59e0b" },
    sky: { border: "rgba(56,189,248,0.45)", pillBg: "rgba(56,189,248,0.16)", pillText: "#7dd3fc", fill: "#38bdf8" },
    indigo: { border: "rgba(129,140,248,0.45)", pillBg: "rgba(129,140,248,0.16)", pillText: "#c7d2fe", fill: "#818cf8" },
  };

  const bandsHtml = (card.bands || [])
    .map((b) => {
      const p = tonePalette[b.tone] || tonePalette.sky;
      const pct = Math.max(2, Math.min(100, Math.round((Number(b.ratio) || 0) * 100)));
      const tagHtml = b.tag ? `<span class="band-tag">${escHtml(b.tag)}</span>` : "";
      return `
        <div class="band" style="border-color:${p.border};">
          <div class="band-head">
            <div class="band-title-wrap">
              <span class="band-title">${escHtml(b.title)}</span>
              ${tagHtml}
            </div>
            <span class="band-pill" style="background:${p.pillBg};color:${p.pillText};">${escHtml(b.pill)}</span>
          </div>
          <div class="band-metric">${escHtml(b.metric)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${p.fill};"></div></div>
          <div class="band-detail">${escHtml(b.detail)}</div>
        </div>
      `;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1600px; height: 900px; overflow: hidden; background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  .frame { width: 1600px; height: 900px; padding: 48px 64px 40px; display: flex; flex-direction: column; justify-content: space-between; background: radial-gradient(circle at 14% 12%, rgba(129,140,248,0.12), transparent 44%), #0f172a; }
  .top-bar { display: flex; align-items: center; justify-content: space-between; }
  .pill { font-size: 18px; font-weight: 700; letter-spacing: 0.08em; padding: 8px 18px; border-radius: 999px; }
  .pill-brand { background: rgba(56,189,248,0.14); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.35); }
  .pill-caveat { background: rgba(245,158,11,0.14); color: #fcd34d; border: 1px solid rgba(245,158,11,0.35); }
  .hero { margin-top: 18px; }
  h1 { font-size: 44px; line-height: 1.15; font-weight: 800; letter-spacing: -0.02em; }
  .subline { margin-top: 10px; font-size: 21px; color: #94a3b8; }
  .bands { display: flex; flex-direction: column; gap: 18px; margin: 18px 0; flex: 1; justify-content: center; }
  .band { background: #1e293b; border: 1.5px solid #334155; border-radius: 18px; padding: 20px 26px; }
  .band-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .band-title-wrap { display: flex; align-items: center; gap: 12px; }
  .band-title { font-size: 26px; font-weight: 700; color: #f8fafc; }
  .band-tag { font-size: 17px; font-weight: 700; padding: 4px 12px; border-radius: 999px; background: rgba(129,140,248,0.18); color: #c7d2fe; border: 1px solid rgba(129,140,248,0.4); }
  .band-pill { font-size: 20px; font-weight: 700; padding: 6px 16px; border-radius: 999px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .band-metric { margin-top: 8px; font-size: 22px; font-weight: 600; color: #e2e8f0; }
  .bar-track { margin-top: 10px; width: 100%; height: 10px; border-radius: 999px; background: #0f172a; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 999px; }
  .band-detail { margin-top: 9px; font-size: 19px; color: #94a3b8; }
  .footer { display: flex; align-items: center; justify-content: space-between; border-top: 1px solid #334155; padding-top: 16px; font-size: 19px; color: #94a3b8; }
  .footer strong { color: #e2e8f0; }
</style>
</head>
<body>
  <div class="frame">
    <div>
      <div class="top-bar">
        <span class="pill pill-brand">${escHtml(card.badgeLeft)}</span>
        <span class="pill pill-caveat">${escHtml(card.badgeRight)}</span>
      </div>
      <div class="hero">
        <h1>${escHtml(card.headline)}</h1>
        <div class="subline">${escHtml(card.subline)}</div>
      </div>
    </div>
    <div class="bands">
      ${bandsHtml}
    </div>
    <div class="footer">
      <span>${escHtml(card.footer)}</span>
      <strong>pubbug.org</strong>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Detect a local Ghostscript binary for deterministic high-DPI PDF page rasterization.
 */
export async function findGhostscriptBinary(overrideBin = "") {
  const candidates = [
    overrideBin,
    process.env.PUBBUG_GS_BIN,
    process.env.GS_BIN,
    "/opt/homebrew/bin/gs",
    "/usr/local/bin/gs",
    "/usr/bin/gs",
  ].filter(Boolean);

  for (const bin of candidates) {
    try {
      await access(bin, fsConstants.X_OK);
      return bin;
    } catch {
      // try next
    }
  }
  return "";
}

async function findExecutable(candidates) {
  for (const bin of candidates.filter(Boolean)) {
    try {
      await access(bin, fsConstants.X_OK);
      return bin;
    } catch {
      // try next
    }
  }
  return "";
}

/**
 * Deterministically rasterize one PDF page via Ghostscript and crop a rectangular region
 * (in rendered pixels at `dpi`, default 240) to a crisp PNG file using macOS `sips` or ImageMagick.
 */
export async function cropPdfRegionToPng(
  { pdfPath, page = 1, dpi = 240, x = 0, y = 0, width, height },
  outPngPath,
  { gsBin = "" } = {},
) {
  const gs = await findGhostscriptBinary(gsBin);
  if (!gs) {
    throw new Error("Ghostscript (gs) binary not found; install ghostscript or pass pre-cropped imagePath");
  }
  const pageNum = Math.max(1, Math.round(Number(page) || 1));
  const dpiNum = Math.max(72, Math.round(Number(dpi) || 240));
  const xPx = Math.max(0, Math.round(Number(x) || 0));
  const yPx = Math.max(0, Math.round(Number(y) || 0));
  const wPx = Math.round(Number(width) || 0);
  const hPx = Math.round(Number(height) || 0);
  if (wPx <= 0 || hPx <= 0) {
    throw new Error(`Invalid PDF crop dimensions: width=${wPx}, height=${hPx}`);
  }

  const tmpDir = await mkdtemp(join(tmpdir(), "ayp-pdf-crop-"));
  const fullPng = join(tmpDir, `page_${pageNum}.png`);
  const targetPng = resolve(outPngPath);
  try {
    await execFileAsync(
      gs,
      [
        "-dSAFER",
        "-dBATCH",
        "-dNOPAUSE",
        "-sDEVICE=png16m",
        `-r${dpiNum}`,
        `-dFirstPage=${pageNum}`,
        `-dLastPage=${pageNum}`,
        `-sOutputFile=${fullPng}`,
        resolve(pdfPath),
      ],
      { timeout: 30_000 },
    );

    const sipsBin = await findExecutable(["/usr/bin/sips"]);
    if (sipsBin) {
      await execFileAsync(
        sipsBin,
        ["-c", String(hPx), String(wPx), "--cropOffset", String(yPx), String(xPx), fullPng, "--out", targetPng],
        { timeout: 20_000 },
      );
    } else {
      const magickBin = await findExecutable(["/opt/homebrew/bin/magick", "/usr/local/bin/magick", "/usr/bin/magick", "/usr/bin/convert"]);
      if (!magickBin) {
        throw new Error("Neither macOS sips nor ImageMagick (magick/convert) found for PNG cropping");
      }
      await execFileAsync(
        magickBin,
        [fullPng, "-crop", `${wPx}x${hPx}+${xPx}+${yPx}`, "+repage", targetPng],
        { timeout: 20_000 },
      );
    }

    const info = await stat(targetPng);
    return { cropped: info.size > 0, pngPath: targetPng, bytes: info.size, dpi: dpiNum };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function imageFileToDataUri(filePath) {
  const buf = await readFile(resolve(filePath));
  const ext = extname(filePath).toLowerCase();
  const mime =
    ext === ".jpg" || ext === ".jpeg"
      ? "image/jpeg"
      : ext === ".webp"
        ? "image/webp"
        : ext === ".gif"
          ? "image/gif"
          : ext === ".svg"
            ? "image/svg+xml"
            : "image/png";
  return `data:${mime};base64,${buf.toString("base64")}`;
}

async function resolvePdfReceiptsCardAssets(card, outputDir) {
  const cropsDir = join(outputDir, "crops");
  let cropsDirReady = false;
  async function ensureCropsDir() {
    if (!cropsDirReady) {
      await mkdir(cropsDir, { recursive: true });
      cropsDirReady = true;
    }
  }

  async function resolveOneImage({ dataUri, imagePath, crop }, cropName) {
    if (dataUri) return dataUri;
    if (imagePath) return imageFileToDataUri(imagePath);
    if (crop) {
      await ensureCropsDir();
      const outPath = join(cropsDir, `${cropName}.png`);
      await cropPdfRegionToPng(crop, outPath);
      return imageFileToDataUri(outPath);
    }
    return "";
  }

  const resolvedPanels = [];
  for (let pIdx = 0; pIdx < (card.panels || []).length; pIdx++) {
    const panel = card.panels[pIdx];
    const resolvedShots = [];
    for (let sIdx = 0; sIdx < (panel.shots || []).length; sIdx++) {
      const shot = panel.shots[sIdx];
      if (shot.kind === "split-table") {
        const headerImageDataUri = await resolveOneImage(
          { dataUri: shot.headerImageDataUri, imagePath: shot.headerImagePath, crop: shot.headerCrop },
          `panel${pIdx + 1}_shot${sIdx + 1}_header`,
        );
        const rowImageDataUri = await resolveOneImage(
          { dataUri: shot.rowImageDataUri, imagePath: shot.rowImagePath, crop: shot.rowCrop },
          `panel${pIdx + 1}_shot${sIdx + 1}_row`,
        );
        resolvedShots.push({ ...shot, headerImageDataUri, rowImageDataUri });
      } else {
        const imageDataUri = await resolveOneImage(
          { dataUri: shot.imageDataUri, imagePath: shot.imagePath, crop: shot.crop },
          `panel${pIdx + 1}_shot${sIdx + 1}`,
        );
        resolvedShots.push({ ...shot, imageDataUri });
      }
    }
    resolvedPanels.push({ ...panel, shots: resolvedShots });
  }
  return { ...card, panels: resolvedPanels };
}

/**
 * Detect a local Chromium-family browser binary capable of --headless=new --screenshot.
 */
export async function findHeadlessBrowser(overrideBin = "") {
  const candidates = [
    overrideBin,
    process.env.PUBBUG_CHROME_BIN,
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
  ].filter(Boolean);

  for (const bin of candidates) {
    try {
      await access(bin, fsConstants.X_OK);
      return bin;
    } catch {
      // try next
    }
  }
  return "";
}

/**
 * Deterministically render a self-contained HTML file to a 1600x900 PNG via headless Chromium/Edge.
 */
export async function renderHtmlFileToPng(
  htmlPath,
  pngPath,
  { width = INFOGRAPHIC_WIDTH, height = INFOGRAPHIC_HEIGHT, browserBin = "" } = {},
) {
  const bin = await findHeadlessBrowser(browserBin);
  if (!bin) {
    return { rendered: false, reason: "No local Chrome/Edge/Chromium binary found", browserBin: "" };
  }
  const profDir = await mkdtemp(join(tmpdir(), "ayp-infographic-"));
  try {
    await execFileAsync(
      bin,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        `--user-data-dir=${profDir}`,
        `--window-size=${width},${height}`,
        "--hide-scrollbars",
        `--screenshot=${resolve(pngPath)}`,
        pathToFileURL(resolve(htmlPath)).href,
      ],
      { timeout: 25_000 },
    );
    const info = await stat(resolve(pngPath));
    return { rendered: info.size > 0, bytes: info.size, browserBin: bin };
  } catch (err) {
    return { rendered: false, reason: err?.message || String(err), browserBin: bin };
  } finally {
    await rm(profDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Export deterministic plain-English tweet infographics (HTML + 1600x900 PNG + manifest + optional browser_sandbox/uploads staging).
 */
export async function exportTweetInfographics(
  manifest,
  outputDir,
  {
    renderPng = true,
    stageUploadsDir = "",
    browserBin = "",
    receiptOverride = null,
    pdfReceiptsOverride = null,
    scorecardOverride = null,
  } = {},
) {
  const dir = resolve(outputDir);
  await mkdir(dir, { recursive: true });
  const stageDir = stageUploadsDir ? resolve(stageUploadsDir) : "";
  if (stageDir) {
    await mkdir(stageDir, { recursive: true });
  }

  const spec = buildInfographicSpec(manifest, { receiptOverride, pdfReceiptsOverride, scorecardOverride });
  const renderedCards = [];
  let hasPdfReceipts = false;

  for (let i = 0; i < spec.cards.length; i++) {
    let card = spec.cards[i];
    const base = card.filename.replace(/\.png$/i, "");
    const htmlPath = join(dir, `${base}.html`);
    const pngPath = join(dir, `${base}.png`);
    let html;
    if (card.kind === "pdf_receipts") {
      hasPdfReceipts = true;
      card = await resolvePdfReceiptsCardAssets(card, dir);
      html = renderPdfReceiptsCardHtml(card);
    } else if (card.kind === "scorecard" || (!card.kind && i > 0)) {
      html = renderScorecardHtml(card);
    } else {
      html = renderReceiptCardHtml(card);
    }
    await writeFile(htmlPath, html, "utf8");

    let pngInfo = { rendered: false, reason: "PNG rendering disabled" };
    if (renderPng) {
      pngInfo = await renderHtmlFileToPng(htmlPath, pngPath, {
        width: spec.width,
        height: spec.height,
        browserBin,
      });
    }

    let stagedUploadPath = "";
    let stagedUploadFilename = "";
    if (stageDir && pngInfo.rendered) {
      stagedUploadFilename = basename(pngPath);
      stagedUploadPath = join(stageDir, stagedUploadFilename);
      await copyFile(pngPath, stagedUploadPath);
    }

    renderedCards.push({
      kind: card.kind || (i === 0 ? "receipt" : "scorecard"),
      targetTweetIndex: card.targetTweetIndex,
      filename: card.filename,
      htmlPath,
      pngPath: pngInfo.rendered ? pngPath : "",
      pngRendered: Boolean(pngInfo.rendered),
      pngBytes: pngInfo.bytes || 0,
      pngError: pngInfo.rendered ? "" : pngInfo.reason || "",
      stagedUploadPath,
      stagedUploadFilename,
      width: spec.width,
      height: spec.height,
      altText: card.altText,
      qcNumbers: card.qcNumbers,
    });
  }

  const qcChecklist = [
    "Visually inspect every rendered PNG via read_file before uploading",
    "Verify every printed & recomputed number matches the primary PDF digit-for-digit",
    "Confirm plain-English labels (zero stats jargon) and calm, non-accusatory framing",
    "Confirm baked-in pubbug.org attribution + 'First-pass AI check — not yet double-checked' footer is legible",
    ...(hasPdfReceipts
      ? [
          "PDF receipt crops: confirm zero peeking adjacent row tops/descenders, zero clipped left/right edge characters, and cleanly aligned highlight boxes",
        ]
      : []),
    "Attach via browser_sandbox/uploads/<filename> and pause inside X Reply modal for human approval before posting",
  ];

  const manifestOut = {
    generatedAt: new Date().toISOString(),
    width: spec.width,
    height: spec.height,
    leaveLastTweetImageFreeForPubBugCard: true,
    qcChecklist,
    cards: renderedCards,
  };

  const manifestPath = join(dir, "infographics-manifest.json");
  await writeFile(manifestPath, JSON.stringify(manifestOut, null, 2) + "\n", "utf8");
  return { outputDir: dir, manifestPath, ...manifestOut };
}
