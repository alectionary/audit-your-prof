#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { computeCohortAnalytics } from "../src/analytics.mjs";
import { DEFAULT_PORT } from "../src/constants.mjs";
import {
  exportQueueBundle,
  generateCohortTableHtml,
  generateSpiderReportMarkdown,
  generateStudentLabBriefMarkdown,
  generateTweetSummary,
  generateTweetSummaryMarkdown,
} from "../src/exporters.mjs";
import { exportTweetInfographics } from "../src/infographics.mjs";
import { getDefaultWorkspaceDir } from "../src/hub.mjs";
import { loadManifest } from "../src/manifest.mjs";
import {
  attachLocalPdfToPaper,
  confirmSeedAuthors,
  expandTier1,
  expandTier2,
  fetchOpenAccessPdfs,
  initFromAuthorSeed,
  initFromPaperSeed,
  inspectTweetSeed,
  runClearinghouseScreen,
  scanAllDownloadedPapers,
  scanPaperWithPubBug,
  submitAllVerifiedToPubBug,
  submitVerifiedPaperToPubBug,
} from "../src/orchestrator.mjs";
import { buildPubBugHandoffForPaper } from "../src/pubbug-handoff.mjs";
import { startUiServer } from "../src/server.mjs";

const USAGE = [
  "audit-your-prof — Local-first due diligence on a professor's or lab's published papers (powered by PubBug)",
  "",
  "Usage:",
  "  audit-your-prof lookup --name <name> [--affiliation <uni>] [--orcid <id>] [--dir <dir>] [--json]",
  "  audit-your-prof seed <doi|url|tweet-url> [--paper <index|doi>] [--dir <dir>] [--json]",
  "  audit-your-prof tweet <tweet-url> [--inspect-only] [--paper <index|doi>] [--dir <dir>] [--json]",
  "  audit-your-prof confirm <author-id...> [--dir <dir>] [--json]",
  "  audit-your-prof expand [--dir <dir>] [--tier2] [--top-coauthors <5>] [--max-works <100>] [--json]",
  "  audit-your-prof screen [--dir <dir>] [--json]",
  "  audit-your-prof fetch [--dir <dir>] [--limit <15>] [--openalex-key <key>] [--json]",
  "  audit-your-prof attach-pdf <doi|paper-id> <file.pdf> [--dir <dir>] [--json]",
  "  audit-your-prof scan [<doi|paper-id> | --all] [--only-unscanned] [--dir <dir>] [--pubbug <path>] [--json]",
  "  audit-your-prof submit-pubbug [<doi|paper-id> | --all] [--dir <dir>] [--api-key <pb_ag_...>] [--allow-duplicate] [--json]",
  "  audit-your-prof status [--dir <dir>] [--json]",
  "  audit-your-prof export [--dir <dir>] [--format bundle|brief|report|html|tweets|infographics] [--spec <file.json>] [--out <path>] [--stage-uploads <dir>] [--no-png] [--json]",
  "  audit-your-prof handoff <doi|paper-id> [--dir <dir>] [--json]",
  "  audit-your-prof app [--port <4322>] [--workspace <dir>] [--open]",
  "  audit-your-prof ui [--dir <dir>] [--port <4322>] [--open]",
].join("\n");

const VALUE_FLAGS = new Set([
  "--name", "--affiliation", "--orcid", "--dir", "--port", "--workspace", "--paper",
  "--top-coauthors", "--max-works", "--limit", "--pubbug", "--format", "--spec", "--out", "--stage-uploads", "--api-key", "--openalex-key",
]);

function getFlag(argv, name) {
  const idx = argv.indexOf(name);
  if (idx < 0 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

function getPositional(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (VALUE_FLAGS.has(tok)) {
      i++;
      continue;
    }
    if (tok.startsWith("--")) continue;
    out.push(tok);
  }
  return out;
}

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { detached: true, stdio: "ignore" }).unref();
}

export async function runCli(argv, { sourcesFactory = null, pubbugAdapter = null } = {}) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(USAGE);
    return 0;
  }

  const pos = getPositional(rest);
  const jsonMode = rest.includes("--json");
  const dir = resolve(getFlag(rest, "--dir") || process.cwd());
  const sources = sourcesFactory ? sourcesFactory(dir) : undefined;

  if (cmd === "lookup") {
    const name = getFlag(rest, "--name") || pos[0] || "";
    const affiliation = getFlag(rest, "--affiliation") || "";
    const orcid = getFlag(rest, "--orcid") || "";
    const res = await initFromAuthorSeed(dir, { name, affiliation, orcid }, { sources });
    if (jsonMode) {
      console.log(JSON.stringify(res.manifest, null, 2));
    } else {
      console.log(`Initialized ${res.manifest.title} in ${dir}`);
      console.log(`Found ${res.manifest.candidateAuthors.length} candidate profile(s):`);
      for (const c of res.manifest.candidateAuthors.slice(0, 5)) {
        console.log(`  - [${c.id}] ${c.name} (${c.affiliations.slice(0, 2).join("; ") || "no affiliation"}) · ${c.worksCount} works · score=${c.score}`);
      }
      console.log(`\nNext: audit-your-prof confirm <author-id> --dir "${dir}"`);
    }
    return 0;
  }

  if (cmd === "seed" || cmd === "tweet") {
    const input = pos[0] || "";
    if (!input) {
      console.error(cmd === "tweet" ? "Provide a Twitter/X tweet URL." : "Provide a paper DOI, URL, or Twitter/X tweet URL.");
      return 2;
    }
    if (cmd === "tweet" && rest.includes("--inspect-only")) {
      const preview = await inspectTweetSeed(input, { sources });
      if (jsonMode) {
        console.log(JSON.stringify(preview, null, 2));
      } else {
        console.log(`Tweet: ${preview.tweet.url} (@${preview.tweet.authorHandle || "unknown"})`);
        console.log(`Extracted ${preview.papers.length} paper reference(s):`);
        preview.papers.forEach((p, idx) => {
          console.log(`  ${idx + 1}. ${p.doi || `${p.type}:${p.id}`} [${p.foundIn}]${p.sourceUrl ? ` (${p.sourceUrl})` : ""}`);
        });
        if (preview.mediaUrls.length > 0) {
          console.log(`Attached media images: ${preview.mediaUrls.length}`);
        }
        if (preview.unresolvedUrls.length > 0) {
          console.log(`Unresolved URLs: ${preview.unresolvedUrls.join(", ")}`);
        }
      }
      return 0;
    }
    const selectedPaper = getFlag(rest, "--paper") || null;
    const res = await initFromPaperSeed(dir, input, { sources, selectedPaper });
    if (jsonMode) {
      console.log(JSON.stringify(res.manifest, null, 2));
    } else {
      const seedCount = (res.manifest.works || []).filter((w) => w.tier === "seed").length;
      if (res.manifest.seed?.tweet?.url) {
        console.log(`Resolved tweet ${res.manifest.seed.tweet.url} (@${res.manifest.seed.tweet.authorHandle || "unknown"}) -> ${seedCount} seed paper(s) in ${dir}`);
        for (const w of (res.manifest.works || []).filter((x) => x.tier === "seed")) {
          console.log(`  - "${w.title}" (${w.doi || w.openalexId})`);
        }
      } else {
        console.log(`Seeded "${res.manifest.seed.title}" (${res.manifest.seed.doi}) in ${dir}`);
      }
      console.log(`Confirmed ${res.manifest.confirmedAuthors.length}/${res.manifest.candidateAuthors.length} seed author(s).`);
    }
    return 0;
  }

  if (cmd === "confirm") {
    if (pos.length === 0) {
      console.error("Provide one or more candidate author IDs to confirm.");
      return 2;
    }
    const manifest = await confirmSeedAuthors(dir, pos);
    if (jsonMode) console.log(JSON.stringify(manifest.confirmedAuthors, null, 2));
    else console.log(`Confirmed ${manifest.confirmedAuthors.length} author(s). Next: audit-your-prof expand --dir "${dir}"`);
    return 0;
  }

  if (cmd === "expand") {
    const maxWorks = Number(getFlag(rest, "--max-works") || 100);
    const t1 = await expandTier1(dir, { sources, maxWorks });
    let t2 = null;
    if (rest.includes("--tier2")) {
      const topK = Number(getFlag(rest, "--top-coauthors") || 5);
      t2 = await expandTier2(dir, { sources, topK });
    }
    if (jsonMode) {
      console.log(JSON.stringify({ tier1: t1.stats, tier2: t2?.stats || null }, null, 2));
    } else {
      console.log(`Tier 1: +${t1.stats.tier1Added} works (${t1.stats.excludedHomonyms} homonyms excluded, ${t1.stats.needsVerification} need p.1 check, ${t1.stats.recurringCoauthors} recurring co-authors).`);
      if (t2) {
        console.log(`Tier 2: +${t2.stats.tier2Added} lab co-author works (${t2.stats.excludedHomonyms} homonyms excluded).`);
      }
    }
    return 0;
  }

  if (cmd === "screen") {
    const out = await runClearinghouseScreen(dir, { sources });
    if (jsonMode) console.log(JSON.stringify(out.clearinghouse, null, 2));
    else console.log(`PubBug clearinghouse: ${out.clearinghouse.matchedCount}/${out.clearinghouse.screenedCount} matched (${out.clearinghouse.status}).`);
    return 0;
  }

  if (cmd === "fetch") {
    const limit = Number(getFlag(rest, "--limit") || 15);
    const openalexApiKey = getFlag(rest, "--openalex-key") || "";
    const out = await fetchOpenAccessPdfs(dir, { limit, openalexApiKey, sources });
    if (jsonMode) console.log(JSON.stringify({ fetched: out.fetched, errors: out.errors }, null, 2));
    else console.log(`Downloaded ${out.fetched.length} OA PDF(s) (${out.errors.length} failed/paywalled).`);
    return 0;
  }

  if (cmd === "attach-pdf") {
    const [paperId, pdfFile] = pos;
    if (!paperId || !pdfFile) {
      console.error("Usage: audit-your-prof attach-pdf <doi|paper-id> <file.pdf> [--dir <dir>]");
      return 2;
    }
    const buf = await readFile(resolve(pdfFile));
    const out = await attachLocalPdfToPaper(dir, paperId, buf, basename(pdfFile));
    if (jsonMode) console.log(JSON.stringify(out.saved, null, 2));
    else console.log(`Attached ${out.saved.path} (${out.saved.bytes} bytes) to "${out.paper.title}".`);
    return 0;
  }

  if (cmd === "scan") {
    const pubbugBin = getFlag(rest, "--pubbug") || "auto";
    if (rest.includes("--all")) {
      const out = await scanAllDownloadedPapers(dir, {
        adapter: pubbugAdapter,
        pubbugBin,
        onlyUnscanned: rest.includes("--only-unscanned"),
      });
      if (jsonMode) console.log(JSON.stringify({ scanned: out.scanned, errors: out.errors }, null, 2));
      else console.log(`Batch scan finished: ${out.scanned.length} paper(s) scanned (${out.errors.length} errors).`);
      return 0;
    }
    const target = pos[0];
    if (!target) {
      console.error("Provide a paper DOI/ID or --all to scan downloaded PDFs.");
      return 2;
    }
    const out = await scanPaperWithPubBug(dir, target, { adapter: pubbugAdapter, pubbugBin });
    if (jsonMode) console.log(JSON.stringify(out, null, 2));
    else console.log(`Scanned "${out.paper.title}": ${out.findingsCount} deterministic flag(s).`);
    return 0;
  }

  if (cmd === "submit-pubbug") {
    const apiKey = getFlag(rest, "--api-key") || "";
    const allowDuplicate = rest.includes("--allow-duplicate");
    if (rest.includes("--all") || pos.length === 0) {
      const out = await submitAllVerifiedToPubBug(dir, { sources, apiKey, allowDuplicate });
      if (jsonMode) console.log(JSON.stringify(out.outcomes, null, 2));
      else {
        console.log(`Processed ${out.outcomes.length} verified paper(s) for PubBug submission:`);
        for (const o of out.outcomes) {
          console.log(`  - ${o.doi}: ${o.status}${o.recordUrl ? ` -> ${o.recordUrl}` : o.contributeUrl ? ` -> ${o.contributeUrl}` : ""}`);
        }
      }
      return 0;
    }
    const out = await submitVerifiedPaperToPubBug(dir, pos[0], { sources, apiKey, allowDuplicate });
    if (jsonMode) console.log(JSON.stringify(out.result, null, 2));
    else {
      console.log(`PubBug submission [${out.result.status}] for ${out.result.doi}`);
      if (out.result.recordUrl) console.log(`Published: ${out.result.recordUrl}`);
      else if (out.result.contributeUrl) console.log(`Handoff URL: ${out.result.contributeUrl}`);
      else if (out.result.blockers?.length) console.error("Blockers:\n- " + out.result.blockers.join("\n- "));
    }
    return out.result.status === "blocked" || out.result.status === "blocked_preflight" ? 2 : 0;
  }

  if (cmd === "status") {
    const { manifest } = await loadManifest(dir);
    const analytics = computeCohortAnalytics(manifest);
    if (jsonMode) {
      console.log(JSON.stringify({ manifest, analytics }, null, 2));
    } else {
      const wf = analytics.coverageWaterfall;
      console.log(`${manifest.title} [${manifest.mode}]`);
      console.log(
        `Works: ${analytics.overall.totalWorks} (Target Author T1: ${analytics.seedAndTier1.totalWorks} [${analytics.seedAndTier1.verifiedDiscrepancyPapers}/${analytics.seedAndTier1.auditedCount} verified], Co-author Ring T2: ${analytics.tier2.totalWorks} [${analytics.tier2.verifiedDiscrepancyPapers}/${analytics.tier2.auditedCount} verified]) | Homonyms excluded: ${analytics.excludedHomonymsCount}`,
      );
      console.log(
        `Coverage: ${wf.auditedCount} audited (${wf.articleAuditedPct ?? "—"}% of ${wf.actualArticlesTotal} articles) | ${wf.counts.books_and_chapters} books/chapters | ${wf.counts.non_paper_stubs} stubs | ${wf.counts.paywalled_closed_articles} closed paywalled | ${wf.counts.oa_blocked_or_failed} OA blocked | ${wf.counts.oa_pending_fetch} OA pending`,
      );
    }
    return 0;
  }

  if (cmd === "export") {
    const { manifest } = await loadManifest(dir);
    const format = getFlag(rest, "--format") || "bundle";
    const outPath = getFlag(rest, "--out");
    if (format === "brief") {
      const md = generateStudentLabBriefMarkdown(manifest);
      if (outPath) await writeFile(resolve(outPath), md, "utf8");
      else process.stdout.write(md);
    } else if (format === "report") {
      const md = generateSpiderReportMarkdown(manifest);
      if (outPath) await writeFile(resolve(outPath), md, "utf8");
      else process.stdout.write(md);
    } else if (format === "html") {
      const html = generateCohortTableHtml(manifest);
      if (outPath) await writeFile(resolve(outPath), html, "utf8");
      else process.stdout.write(html);
    } else if (format === "tweets") {
      if (jsonMode) {
        const data = JSON.stringify(generateTweetSummary(manifest), null, 2) + "\n";
        if (outPath) await writeFile(resolve(outPath), data, "utf8");
        else process.stdout.write(data);
      } else {
        const md = generateTweetSummaryMarkdown(manifest);
        if (outPath) await writeFile(resolve(outPath), md, "utf8");
        else process.stdout.write(md);
      }
    } else if (format === "infographics") {
      const targetDir = outPath ? resolve(outPath) : resolve(dir, "exports", "infographics");
      const stageUploadsDir = getFlag(rest, "--stage-uploads") || "";
      const specPath = getFlag(rest, "--spec") || "";
      const renderPng = !rest.includes("--no-png");
      let overrides = {};
      if (specPath) {
        overrides = JSON.parse(await readFile(resolve(specPath), "utf8"));
      }
      const out = await exportTweetInfographics(manifest, targetDir, {
        renderPng,
        stageUploadsDir,
        receiptOverride: overrides.receiptOverride || null,
        pdfReceiptsOverride: overrides.pdfReceiptsOverride || null,
        scorecardOverride: overrides.scorecardOverride || null,
      });
      if (jsonMode) {
        console.log(JSON.stringify(out, null, 2));
      } else {
        console.log(`Exported ${out.cards.length} infographic card(s) to ${out.outputDir}`);
        for (const c of out.cards) {
          console.log(
            `  - Tweet ${c.targetTweetIndex}: ${c.pngRendered ? c.pngPath : `${c.htmlPath} (HTML only)`}${c.stagedUploadPath ? ` -> staged ${c.stagedUploadFilename}` : ""}`,
          );
        }
      }
    } else {
      const res = await exportQueueBundle(manifest, outPath || resolve(dir, "exports"));
      console.log(`Exported ${res.written.length} file(s) to ${res.outputDir}`);
    }
    return 0;
  }

  if (cmd === "handoff") {
    const target = pos[0];
    const { manifest } = await loadManifest(dir);
    const paper = (manifest.works || []).find((w) => w.id === target || w.doi === String(target || "").toLowerCase());
    if (!paper) {
      console.error(`Paper not found: ${target}`);
      return 2;
    }
    const res = buildPubBugHandoffForPaper(paper);
    if (jsonMode) console.log(JSON.stringify(res, null, 2));
    else if (res.ready) console.log(`PubBug Contribute Draft URL:\n${res.contributeUrl}`);
    else {
      console.error("Handoff blocked:\n- " + res.blockers.join("\n- "));
      return 2;
    }
    return 0;
  }

  if (cmd === "app" || cmd === "ui") {
    const port = Number(getFlag(rest, "--port") || DEFAULT_PORT);
    const workspaceDir = resolve(getFlag(rest, "--workspace") || getDefaultWorkspaceDir());
    const initialDir = cmd === "ui" ? dir : null;
    const srv = await startUiServer({ initialDir, workspaceDir, port, sourcesFactory, pubbugAdapter });
    console.log(`Audit Your Prof running locally at ${srv.url}`);
    if (rest.includes("--open")) openBrowser(srv.url);
    await new Promise(() => {});
  }

  console.error(`Unknown command "${cmd}". Run with --help for usage.`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(String(err?.message || err));
      process.exit(1);
    });
}
