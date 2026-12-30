import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { computeCohortAnalytics } from "./analytics.mjs";

function csvEscape(v) {
  const s = String(v ?? "");
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function htmlEscape(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function generateWorksCsv(works) {
  const headers = [
    "doi",
    "tier",
    "year",
    "type",
    "title",
    "venue",
    "publisher",
    "doi_prefix",
    "is_oa",
    "oa_pdf_url",
    "is_retracted",
    "has_correction",
    "pubbug_clearinghouse",
    "review_status",
    "findings_count",
    "matched_authors",
    "disambiguation_reason",
  ];
  const lines = [headers.join(",")];
  for (const w of works || []) {
    lines.push(
      [
        w.doi,
        w.tier,
        w.year ?? "",
        w.type || "",
        w.title,
        w.venue,
        w.publisher,
        w.doiPrefix,
        w.isOa ? "true" : "false",
        w.oaPdfUrl,
        w.isRetracted ? "true" : "false",
        w.hasCorrection ? "true" : "false",
        w.clearinghouseMatch ? "matched" : "greenfield",
        w.reviewStatus,
        (w.findings || []).length,
        (w.matchedAuthors || []).join("; "),
        w.disambiguationReason,
      ]
        .map(csvEscape)
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}

export function generateCohortTableHtml(manifest) {
  const stats = computeCohortAnalytics(manifest);
  const wf = stats.coverageWaterfall;
  const fmtPct = (v) => (v === null || v === undefined ? "—" : `${v.toFixed(1)}%`);
  const fmtRate = (v) => (v === null || v === undefined ? "—" : v.toFixed(2));

  const slices = [
    stats.seedAndTier1,
    stats.tier2,
    stats.overall,
    ...(stats.quantitative.totalWorks > 0 ? [stats.quantitative] : []),
    ...(stats.nonQuantitative.totalWorks > 0 ? [stats.nonQuantitative] : []),
  ];

  const sliceRowsHtml = slices
    .map((row, idx) => {
      const sb = row.severityBreakdown || {};
      const highlight = idx === 0 || idx === 1 ? ' class="highlight"' : "";
      return `        <tr${highlight}>
          <td class="label">${htmlEscape(row.label)}</td>
          <td class="num">${row.totalWorks}</td>
          <td class="num">${row.auditedCount}</td>
          <td class="num strong">${fmtPct(row.discrepancyRatePct)} <span class="muted">(${row.verifiedDiscrepancyPapers})</span></td>
          <td class="num">${fmtRate(row.findingsPer100Pages)}</td>
          <td class="num">${sb.decisionErrorPapers ?? 0}</td>
          <td class="num">${sb.criticalPapers ?? 0}</td>
          <td class="num">${sb.highPapers ?? 0}</td>
          <td class="num">${(sb.mediumPapers ?? 0) + (sb.lowPapers ?? 0)}</td>
        </tr>`;
    })
    .join("\n");

  const waterfallRowsHtml = wf.rows
    .filter((r) => r.count > 0 || r.key === "audited")
    .map((r) => {
      const highlight = r.key === "audited" ? ' class="highlight"' : "";
      return `        <tr${highlight}>
          <td class="label">${htmlEscape(r.label)}</td>
          <td class="num strong">${r.count}</td>
          <td class="num">${fmtPct(r.pctOfTotal)}</td>
          <td class="muted">${htmlEscape(r.note)}</td>
        </tr>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Cohort Audit Summary — ${htmlEscape(manifest.title)}</title>
  <style>
    :root { --bg:#ffffff; --fg:#111827; --muted:#4b5563; --border:#e5e7eb; --card:#f8fafc; --accent:#1d4ed8; }
    @media (prefers-color-scheme: dark) {
      :root { --bg:#0f172a; --fg:#f1f5f9; --muted:#94a3b8; --border:#1e293b; --card:#1e293b; --accent:#60a5fa; }
    }
    * { box-sizing:border-box; }
    body { margin:0; padding:16px; background:var(--bg); color:var(--fg); font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
    .wrap { max-width:960px; margin:0 auto; }
    .hdr { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:baseline; gap:8px; padding-bottom:8px; border-bottom:1px solid var(--border); margin-bottom:12px; }
    h1 { margin:0; font-size:15px; font-weight:600; }
    h2 { margin:16px 0 6px; font-size:13px; font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:0.03em; }
    .sub { font-size:12px; color:var(--muted); }
    .tbl-wrap { width:100%; overflow-x:auto; }
    table { width:100%; border-collapse:collapse; font-size:12px; font-variant-numeric:tabular-nums; }
    th, td { padding:6px 8px; border-bottom:1px solid var(--border); text-align:left; white-space:nowrap; }
    th { font-weight:600; color:var(--muted); }
    th.num, td.num { text-align:right; }
    td.label { font-weight:500; }
    td.strong { font-weight:600; }
    td.muted, .muted { color:var(--muted); font-weight:400; white-space:normal; }
    tr.highlight { background:var(--card); }
    tr.highlight td.label, tr.highlight td.strong { color:var(--accent); }
    .foot { margin-top:12px; padding-top:8px; border-top:1px solid var(--border); font-size:12px; color:var(--muted); }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hdr">
      <h1>Cohort Verification Summary — ${htmlEscape(manifest.title)}</h1>
      <div class="sub">Target Author(s) vs. Co-author Ring Split · Generated ${new Date().toISOString().slice(0, 10)} · Evidence-Only</div>
    </div>

    <h2>Authorship Split &amp; Discrepancy Rates</h2>
    <div class="tbl-wrap">
      <table>
        <thead>
          <tr>
            <th>Cohort Slice</th>
            <th class="num">DOIs</th>
            <th class="num">Audited</th>
            <th class="num">Verified Rate</th>
            <th class="num">/ 100 pp.</th>
            <th class="num">Decision (α=.05)</th>
            <th class="num">Critical</th>
            <th class="num">High</th>
            <th class="num">Med / Low</th>
          </tr>
        </thead>
        <tbody>
${sliceRowsHtml}
        </tbody>
      </table>
    </div>

    <h2>DOI Coverage Waterfall (${wf.totalAdmitted} Admitted DOIs → ${wf.auditedCount} Audited${wf.actualArticlesTotal > 0 ? ` · ${fmtPct(wf.articleAuditedPct)} of ${wf.actualArticlesTotal} actual articles` : ""})</h2>
    <div class="tbl-wrap">
      <table>
        <thead>
          <tr>
            <th>Category</th>
            <th class="num">DOIs</th>
            <th class="num">% of ${wf.totalAdmitted}</th>
            <th>Explanation</th>
          </tr>
        </thead>
        <tbody>
${waterfallRowsHtml}
        </tbody>
      </table>
    </div>

    <div class="foot">
      <strong>Evidence-Only Notice:</strong> Counts reflect visually/arithmetically verified findings only (${stats.excludedHomonymsCount} homonym(s) excluded). Absence of flags or unretrieved paywalled papers is not a clean bill of health; paywalls and bot gates are never bypassed.
    </div>
  </div>
</body>
</html>
`;
}

export function generateSpiderReportMarkdown(manifest) {
  const stats = computeCohortAnalytics(manifest);
  const wf = stats.coverageWaterfall;
  const confirmed = manifest.confirmedAuthors || [];
  const works = manifest.works || [];
  const tier1 = works.filter((w) => w.tier === "tier1");
  const tier2 = works.filter((w) => w.tier === "tier2");
  const needsVer = works.filter((w) => w.tier === "needs_verification");
  const homonyms = manifest.excludedHomonyms || [];

  const fmtPct = (v) => (v === null || v === undefined ? "—" : `${v.toFixed(1)}%`);
  const fmtRate = (v) => (v === null || v === undefined ? "—" : v.toFixed(2));

  const lines = [
    `# Literature Audit & Spider Report — ${manifest.title}`,
    "",
    `- **Generated UTC:** \`${new Date().toISOString()}\``,
    `- **Seed Mode:** \`${manifest.mode}\``,
    manifest.seed?.tweet?.url
      ? `- **Seed Tweet:** ${manifest.seed.tweet.url}${manifest.seed.tweet.authorHandle ? ` (@${manifest.seed.tweet.authorHandle})` : ""}`
      : null,
    manifest.seed?.doi ? `- **Seed DOI:** \`${manifest.seed.doi}\` (${manifest.seed.title || ""})` : null,
    manifest.seed?.additionalSeeds?.length
      ? `- **Additional Seed DOIs (from tweet):** ${manifest.seed.additionalSeeds.map((s) => `\`${s.doi || s.openalexId}\``).join(", ")}`
      : null,
    manifest.query?.name ? `- **Query:** ${manifest.query.name}${manifest.query.affiliation ? ` · ${manifest.query.affiliation}` : ""}` : null,
    `- **Disambiguated Scope:** **${stats.overall.totalWorks} admitted works** (${stats.seedAndTier1.totalWorks} authored by target researcher(s) [Seed + Tier 1], ${tier2.length} Tier-2 co-author ring only [excl. target researcher(s)], ${stats.overall.oaCount} OA, ${needsVer.length} deferred for page-1 verification, **${homonyms.length} homonyms excluded**).`,
    `- **PubBug Clearinghouse:** ${manifest.clearinghouse?.status === "ok" ? `${manifest.clearinghouse.matchedCount} / ${manifest.clearinghouse.screenedCount} matched` : "not run / unavailable"} (*absence of a clearinghouse record is NOT a clean bill of health*).`,
    `- **Retractions / Corrections in Metadata:** ${stats.overall.retractedCount} retracted · ${stats.overall.correctionCount} correction/erratum notices.`,
    "",
    "> **Evidence-Only Notice:** This report summarizes deterministic statistical/arithmetic checks and public bibliographic metadata. Automated flags require human visual inspection against the original PDF before being treated as confirmed discrepancies.",
    "",
    "## Cohort Verification Summary (Target Author vs. Co-author Ring Split)",
    "",
    "| Slice | Works | OA | Audited | Verified Discrepancy Papers | Rate | Decision (α=.05) | Verified Findings | Pages | Findings / 100 pp |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ].filter((x) => x !== null);

  for (const row of [stats.seedAndTier1, stats.tier2, stats.overall, stats.quantitative, stats.nonQuantitative]) {
    lines.push(
      `| ${row.label} | ${row.totalWorks} | ${row.oaCount} | ${row.auditedCount} | ${row.verifiedDiscrepancyPapers} | ${fmtPct(row.discrepancyRatePct)} | ${row.severityBreakdown?.decisionErrorPapers ?? 0} | ${row.verifiedFindings} | ${row.totalPages} | ${fmtRate(row.findingsPer100Pages)} |`,
    );
  }

  lines.push(
    "",
    `## DOI Coverage Waterfall (${wf.totalAdmitted} Admitted → ${wf.auditedCount} Audited; ${fmtPct(wf.articleAuditedPct)} of ${wf.actualArticlesTotal} Actual Articles)`,
    "",
    "| Category | DOIs | % of Admitted | Notes |",
    "|---|---:|---:|---|",
  );
  for (const r of wf.rows) {
    if (r.count > 0 || r.key === "audited") {
      lines.push(`| ${r.label} | ${r.count} | ${fmtPct(r.pctOfTotal)} | ${r.note} |`);
    }
  }

  if (stats.byPublisherPrefix.length > 0) {
    lines.push(
      "",
      "## Breakdown by Publisher Prefix",
      "",
      "| Publisher / Prefix | Works | OA | Retracted | Audited | Verified Discrepancy Papers | Verified Findings |",
      "|---|---:|---:|---:|---:|---:|---:|",
    );
    for (const p of stats.byPublisherPrefix.slice(0, 15)) {
      lines.push(
        `| ${p.label} | ${p.totalWorks} | ${p.oaCount} | ${p.retractedCount} | ${p.auditedCount} | ${p.verifiedDiscrepancyPapers} | ${p.verifiedFindings} |`,
      );
    }
  }

  lines.push(
    "",
    "## Confirmed Seed Author(s)",
    "",
    "| Author | Verified Affiliation(s) | ORCID | OpenAlex ID(s) |",
    "|---|---|---|---|",
  );
  for (const a of confirmed) {
    lines.push(
      `| ${a.name} | ${(a.affiliations || []).slice(0, 2).join("; ") || "—"} | ${a.orcid || "None"} | ${(a.openalexIds || []).join(", ") || "—"} |`,
    );
  }

  if (homonyms.length > 0) {
    lines.push(
      "",
      `## Excluded Homonyms Audit Log (${homonyms.length})`,
      "",
      "| DOI / ID | Title | Year | Exclusion Reason |",
      "|---|---|---:|---|",
    );
    for (const h of homonyms.slice(0, 50)) {
      lines.push(`| \`${h.doi || h.openalexId || "—"}\` | ${(h.title || "").replace(/\|/g, "\\|")} | ${h.year ?? "—"} | ${(h.reason || "").replace(/\|/g, "\\|")} |`);
    }
  }

  return lines.join("\n") + "\n";
}

export function generateStudentLabBriefMarkdown(manifest) {
  const stats = computeCohortAnalytics(manifest);
  const wf = stats.coverageWaterfall;
  const works = manifest.works || [];
  const verified = works.filter((w) => w.reviewStatus === "verified_discrepancy" || w.reviewStatus === "published");
  const flagged = works.filter((w) => w.reviewStatus === "flagged_unverified");
  const retracted = works.filter((w) => w.isRetracted || w.hasCorrection);
  const fmtPct = (v) => (v === null || v === undefined ? "—" : `${v.toFixed(1)}%`);

  const lines = [
    `# Lab Literature Due-Diligence Brief — ${manifest.title}`,
    "",
    `*Generated locally with [Audit Your Prof](https://audityourprof.org) (powered by [PubBug](https://pubbug.org)) on ${new Date().toISOString().slice(0, 10)}.*`,
    "",
    "## Snapshot",
    manifest.seed?.tweet?.url
      ? `- **Source tweet:** ${manifest.seed.tweet.url}${manifest.seed.tweet.authorHandle ? ` (@${manifest.seed.tweet.authorHandle})` : ""}`
      : null,
    `- **Disambiguated papers in scope:** ${stats.overall.totalWorks} (${stats.seedAndTier1.totalWorks} authored by target researcher(s) [Seed + Tier 1], ${stats.tier2.totalWorks} in Tier-2 co-author ring without target researcher(s))`,
    `- **Homonyms safely excluded:** ${stats.excludedHomonymsCount} (preventing false attribution from researchers with similar names)`,
    `- **Coverage waterfall:** ${wf.auditedCount} audited (${fmtPct(wf.articleAuditedPct)} of ${wf.actualArticlesTotal} actual articles) · ${wf.counts.books_and_chapters} books/chapters · ${wf.counts.non_paper_stubs} non-paper stubs · ${wf.counts.paywalled_closed_articles} closed paywalled articles · ${wf.counts.oa_blocked_or_failed} OA blocked/failed · ${wf.counts.oa_pending_fetch} OA pending`,
    `- **Authorship split (verified discrepancies):** Target author(s): ${stats.seedAndTier1.verifiedDiscrepancyPapers}/${stats.seedAndTier1.auditedCount} (${fmtPct(stats.seedAndTier1.discrepancyRatePct)}) · Co-author ring only: ${stats.tier2.verifiedDiscrepancyPapers}/${stats.tier2.auditedCount} (${fmtPct(stats.tier2.discrepancyRatePct)})`,
    `- **PubBug clearinghouse records:** ${manifest.clearinghouse?.matchedCount ?? 0} existing record(s)`,
    `- **Official retractions / corrections in metadata:** ${stats.overall.retractedCount} retracted, ${stats.overall.correctionCount} corrected`,
    `- **Papers inspected locally:** ${stats.overall.auditedCount} (${verified.length} with verified mathematical/statistical discrepancies, ${flagged.length} with unverified automated flags)`,
    "",
    "## What This Does — and Does Not — Tell You",
    "- **Automated flags are starting points, not verdicts.** Rounding, one-tailed tests, multiple-testing corrections, or PDF text-extraction shifts can trigger flags on completely valid work.",
    "- **Zero flags is not a clean bill of health.** Deterministic checks cannot inspect paywalled PDFs, raw lab notebooks, or unpublished data.",
    "- **Use this alongside normal due diligence:** Read the lab's key papers, check open code/data availability, and talk to current and former grad students.",
  ].filter((x) => x !== null);

  if (retracted.length > 0) {
    lines.push("", "## Papers with Retraction or Correction Metadata");
    for (const w of retracted) {
      lines.push(`- **${w.title}** (${w.year || "n.d."}) — \`${w.doi || w.openalexId}\` — ${w.retractionNote || (w.isRetracted ? "Retracted" : "Correction recorded")}`);
    }
  }

  if (verified.length > 0) {
    lines.push("", "## Papers with Visually/Arithmetically Verified Discrepancies");
    for (const w of verified) {
      lines.push(`- **${w.title}** (${w.year || "n.d."}) — \`${w.doi || w.openalexId}\``);
      for (const f of (w.findings || []).slice(0, 6)) {
        lines.push(`  - \`${f.detector}\` [${f.severity}]: ${f.label}${f.reported ? ` (reported: ${f.reported}${f.computed ? `; computed: ${f.computed}` : ""})` : ""}`);
      }
    }
  }

  if (flagged.length > 0) {
    lines.push("", "## Automated Flags Awaiting Manual PDF Verification");
    for (const w of flagged) {
      lines.push(`- **${w.title}** (${w.year || "n.d."}) — \`${w.doi || w.openalexId}\` — ${(w.findings || []).length} automated flag(s) to check on the PDF`);
    }
  }

  lines.push(
    "",
    "## Suggested Questions for a Lab Visit / Journal Club",
    "1. Are analysis scripts and anonymized datasets typically shared alongside lab papers?",
    "2. How does the lab verify tables, statistics, and figures before journal submission?",
    "3. When typos or calculation errors are discovered post-publication, how does the lab handle corrections?",
    "",
  );

  return lines.join("\n");
}

export async function exportQueueBundle(manifest, outputDir) {
  const dir = resolve(outputDir);
  await mkdir(dir, { recursive: true });
  const works = manifest.works || [];
  const tier1 = works.filter((w) => w.tier === "tier1");
  const tier2 = works.filter((w) => w.tier === "tier2");

  const files = [
    ["SPIDER-REPORT.md", generateSpiderReportMarkdown(manifest)],
    ["LAB-BRIEF.md", generateStudentLabBriefMarkdown(manifest)],
    ["COHORT-SUMMARY.html", generateCohortTableHtml(manifest)],
    ["tier1_dois.txt", tier1.map((w) => w.doi).filter(Boolean).join("\n") + (tier1.length ? "\n" : "")],
    ["tier1_works.csv", generateWorksCsv(tier1)],
    ["tier2_coauthor_ring_dois.txt", tier2.map((w) => w.doi).filter(Boolean).join("\n") + (tier2.length ? "\n" : "")],
    ["tier2_coauthor_ring_works.csv", generateWorksCsv(tier2)],
  ];

  const written = [];
  for (const [name, content] of files) {
    const p = join(dir, name);
    await writeFile(p, content, "utf8");
    written.push(p);
  }
  return { outputDir: dir, written };
}
