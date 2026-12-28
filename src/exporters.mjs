import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { computeCohortAnalytics } from "./analytics.mjs";

function csvEscape(v) {
  const s = String(v ?? "");
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function generateWorksCsv(works) {
  const headers = [
    "doi",
    "tier",
    "year",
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

export function generateSpiderReportMarkdown(manifest) {
  const stats = computeCohortAnalytics(manifest);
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
    manifest.seed?.doi ? `- **Seed DOI:** \`${manifest.seed.doi}\` (${manifest.seed.title || ""})` : null,
    manifest.query?.name ? `- **Query:** ${manifest.query.name}${manifest.query.affiliation ? ` · ${manifest.query.affiliation}` : ""}` : null,
    `- **Disambiguated Scope:** **${stats.overall.totalWorks} admitted works** (${tier1.length} Tier-1 author works, ${tier2.length} Tier-2 lab/collaborator works, ${stats.overall.oaCount} OA, ${needsVer.length} deferred for page-1 verification, **${homonyms.length} homonyms excluded**).`,
    `- **PubBug Clearinghouse:** ${manifest.clearinghouse?.status === "ok" ? `${manifest.clearinghouse.matchedCount} / ${manifest.clearinghouse.screenedCount} matched` : "not run / unavailable"} (*absence of a clearinghouse record is NOT a clean bill of health*).`,
    `- **Retractions / Corrections in Metadata:** ${stats.overall.retractedCount} retracted · ${stats.overall.correctionCount} correction/erratum notices.`,
    "",
    "> **Evidence-Only Notice:** This report summarizes deterministic statistical/arithmetic checks and public bibliographic metadata. Automated flags require human visual inspection against the original PDF before being treated as confirmed discrepancies.",
    "",
    "## Cohort Verification Summary",
    "",
    "| Slice | Works | OA | Audited | Verified Discrepancy Papers | Rate | Verified Findings | Pages | Findings / 100 pp |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
  ].filter((x) => x !== null);

  for (const row of [stats.overall, stats.seedAndTier1, stats.tier2, stats.quantitative, stats.nonQuantitative]) {
    lines.push(
      `| ${row.label} | ${row.totalWorks} | ${row.oaCount} | ${row.auditedCount} | ${row.verifiedDiscrepancyPapers} | ${fmtPct(row.discrepancyRatePct)} | ${row.verifiedFindings} | ${row.totalPages} | ${fmtRate(row.findingsPer100Pages)} |`,
    );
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
  const works = manifest.works || [];
  const verified = works.filter((w) => w.reviewStatus === "verified_discrepancy" || w.reviewStatus === "published");
  const flagged = works.filter((w) => w.reviewStatus === "flagged_unverified");
  const retracted = works.filter((w) => w.isRetracted || w.hasCorrection);

  const lines = [
    `# Lab Literature Due-Diligence Brief — ${manifest.title}`,
    "",
    `*Generated locally with [Audit Your Prof](https://audityourprof.org) (powered by [PubBug](https://pubbug.org)) on ${new Date().toISOString().slice(0, 10)}.*`,
    "",
    "## Snapshot",
    `- **Disambiguated papers in scope:** ${stats.overall.totalWorks} (${stats.seedAndTier1.totalWorks} by professor, ${stats.tier2.totalWorks} from lab/collaborator network)`,
    `- **Homonyms safely excluded:** ${stats.excludedHomonymsCount} (preventing false attribution from researchers with similar names)`,
    `- **Open-access PDFs available:** ${stats.overall.oaCount}`,
    `- **PubBug clearinghouse records:** ${manifest.clearinghouse?.matchedCount ?? 0} existing record(s)`,
    `- **Official retractions / corrections in metadata:** ${stats.overall.retractedCount} retracted, ${stats.overall.correctionCount} corrected`,
    `- **Papers inspected locally:** ${stats.overall.auditedCount} (${verified.length} with verified mathematical/statistical discrepancies, ${flagged.length} with unverified automated flags)`,
    "",
    "## What This Does — and Does Not — Tell You",
    "- **Automated flags are starting points, not verdicts.** Rounding, one-tailed tests, multiple-testing corrections, or PDF text-extraction shifts can trigger flags on completely valid work.",
    "- **Zero flags is not a clean bill of health.** Deterministic checks cannot inspect paywalled PDFs, raw lab notebooks, or unpublished data.",
    "- **Use this alongside normal due diligence:** Read the lab's key papers, check open code/data availability, and talk to current and former grad students.",
  ];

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
