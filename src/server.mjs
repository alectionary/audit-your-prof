import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyVerificationBundle,
  buildPaperVerificationPrompt,
  detectAiBackends,
  loadSettings,
  runAiVerification,
  saveSettings,
} from "./ai-runner.mjs";
import { computeCohortAnalytics } from "./analytics.mjs";
import { DEFAULT_PORT, STATE_DIRNAME, VALID_REVIEW_STATUSES } from "./constants.mjs";
import {
  exportQueueBundle,
  generateCohortTableHtml,
  generateSpiderReportMarkdown,
  generateStudentLabBriefMarkdown,
  generateTweetSummary,
  generateTweetSummaryMarkdown,
} from "./exporters.mjs";
import {
  cloneDemoIntoWorkspace,
  deleteLocalLab,
  getDefaultWorkspaceDir,
  listHubLabs,
  slugifyLabName,
  uniqueLabDir,
} from "./hub.mjs";
import { excludeWorkAsHomonym, loadManifest, saveManifest } from "./manifest.mjs";
import {
  attachLocalPdfToPaper,
  confirmSeedAuthors,
  expandTier1,
  expandTier2,
  fetchOpenAccessPdfs,
  initFromAuthorSeed,
  initFromPaperSeed,
  inspectTweetSeed,
  maybeAutoSubmitToPubBug,
  runClearinghouseScreen,
  scanAllDownloadedPapers,
  scanPaperWithPubBug,
  submitAllVerifiedToPubBug,
  submitVerifiedPaperToPubBug,
} from "./orchestrator.mjs";
import { PubBugAdapter } from "./pubbug-adapter.mjs";
import { buildPubBugHandoffForPaper } from "./pubbug-handoff.mjs";
import { normalizeDoi } from "./rate-limit.mjs";
import { renderPdfPageToPng } from "./sources/pdf-fetcher.mjs";
import { parseTweetUrl } from "./sources/twitter.mjs";

const UI_HTML_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "index.html");

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 60 * 1024 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        rejectPromise(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolvePromise(raw ? JSON.parse(raw) : {});
      } catch (e) {
        rejectPromise(new Error(`Invalid JSON body: ${e.message}`));
      }
    });
    req.on("error", rejectPromise);
  });
}

function maskKey(k) {
  const s = String(k || "").trim();
  if (!s) return "";
  if (s.length <= 10) return "••••••";
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

export function createAppHandler({
  initialDir = null,
  workspaceDir = getDefaultWorkspaceDir(),
  sourcesFactory = null,
  pubbugAdapter = null,
  settingsPath = undefined,
} = {}) {
  let activeDir = initialDir ? resolve(initialDir) : null;
  const getSources = (dir) => (sourcesFactory ? sourcesFactory(dir) : undefined);
  const adapter = pubbugAdapter || new PubBugAdapter();

  return async function handleRequest(req, res) {
    await mkdir(workspaceDir, { recursive: true });
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    const path = parsed.pathname;

    try {
      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        const html = await readFile(UI_HTML_PATH, "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && path === "/api/health") {
        const engine = await adapter.getEngineInfo();
        const settings = await loadSettings(settingsPath);
        const keyPresent = Boolean(process.env.PUBBUG_API_KEY || settings?.pubbugApiKey);
        sendJson(res, 200, {
          ok: true,
          activeDir,
          workspaceDir,
          engine,
          aiBackends: detectAiBackends(),
          pubbugSubmission: {
            hasApiKey: keyPresent,
            autoSubmitToPubBug: Boolean(settings?.autoSubmitToPubBug),
          },
        });
        return;
      }

      if (req.method === "GET" && path === "/api/settings") {
        const settings = await loadSettings(settingsPath);
        const effectiveKey = process.env.PUBBUG_API_KEY || settings?.pubbugApiKey || "";
        const effectiveOaKey =
          process.env.OPENALEX_API_KEY || process.env.OPENALEXAPIKEY || settings?.openalexApiKey || "";
        sendJson(res, 200, {
          hasPubBugApiKey: Boolean(effectiveKey),
          maskedPubBugApiKey: maskKey(effectiveKey),
          autoSubmitToPubBug: Boolean(settings?.autoSubmitToPubBug),
          keySource: process.env.PUBBUG_API_KEY ? "env" : settings?.pubbugApiKey ? "settings" : "none",
          hasOpenAlexApiKey: Boolean(effectiveOaKey),
          maskedOpenAlexApiKey: maskKey(effectiveOaKey),
          openAlexKeySource:
            process.env.OPENALEX_API_KEY || process.env.OPENALEXAPIKEY
              ? "env"
              : settings?.openalexApiKey
                ? "settings"
                : "none",
        });
        return;
      }

      if (req.method === "POST" && path === "/api/settings") {
        const body = await readJsonBody(req);
        const patch = {};
        if (typeof body.autoSubmitToPubBug === "boolean") {
          patch.autoSubmitToPubBug = body.autoSubmitToPubBug;
        }
        if (typeof body.pubbugApiKey === "string") {
          patch.pubbugApiKey = body.pubbugApiKey.trim();
        }
        if (typeof body.openalexApiKey === "string") {
          patch.openalexApiKey = body.openalexApiKey.trim();
        }
        const saved = await saveSettings(patch, settingsPath);
        const effectiveKey = process.env.PUBBUG_API_KEY || saved?.pubbugApiKey || "";
        const effectiveOaKey =
          process.env.OPENALEX_API_KEY || process.env.OPENALEXAPIKEY || saved?.openalexApiKey || "";
        sendJson(res, 200, {
          ok: true,
          hasPubBugApiKey: Boolean(effectiveKey),
          maskedPubBugApiKey: maskKey(effectiveKey),
          autoSubmitToPubBug: Boolean(saved?.autoSubmitToPubBug),
          hasOpenAlexApiKey: Boolean(effectiveOaKey),
          maskedOpenAlexApiKey: maskKey(effectiveOaKey),
        });
        return;
      }

      if (req.method === "GET" && path === "/api/hub/labs") {
        const labs = await listHubLabs({ workspaceDir, activeDir });
        sendJson(res, 200, { labs, activeDir, workspaceDir });
        return;
      }

      if (req.method === "POST" && path === "/api/hub/open") {
        const body = await readJsonBody(req);
        if (!body.dir || !existsSync(resolve(body.dir))) {
          sendJson(res, 404, { error: "Lab directory not found" });
          return;
        }
        activeDir = resolve(body.dir);
        const { manifest } = await loadManifest(activeDir);
        sendJson(res, 200, { activeDir, manifest, analytics: computeCohortAnalytics(manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/hub/clone-demo") {
        const dest = await cloneDemoIntoWorkspace(workspaceDir);
        activeDir = dest;
        const { manifest } = await loadManifest(activeDir);
        sendJson(res, 200, { activeDir, manifest, analytics: computeCohortAnalytics(manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/hub/delete") {
        const body = await readJsonBody(req);
        await deleteLocalLab(body.dir, workspaceDir);
        if (activeDir && resolve(body.dir) === activeDir) activeDir = null;
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && path === "/api/seed/author") {
        const body = await readJsonBody(req);
        const slug = slugifyLabName(`${body.name || "prof"}-${body.affiliation || ""}`, "prof-audit");
        const dest = uniqueLabDir(workspaceDir, slug);
        const out = await initFromAuthorSeed(
          dest,
          { name: body.name, affiliation: body.affiliation, orcid: body.orcid },
          { sources: getSources(dest) },
        );
        activeDir = dest;
        sendJson(res, 200, { activeDir, manifest: out.manifest, analytics: computeCohortAnalytics(out.manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/seed/tweet/preview") {
        const body = await readJsonBody(req);
        const input = String(body.input || body.url || "").trim();
        if (!input) {
          sendJson(res, 400, { error: "Provide a Twitter/X tweet URL to inspect." });
          return;
        }
        const preview = await inspectTweetSeed(input, { sources: getSources(workspaceDir) });
        sendJson(res, 200, preview);
        return;
      }

      if (req.method === "POST" && path === "/api/seed/paper") {
        const body = await readJsonBody(req);
        const tweetParsed = parseTweetUrl(body.input || "");
        const slugBase = tweetParsed
          ? `tweet-${tweetParsed.handle || "post"}-${tweetParsed.id}`
          : body.input || "paper-audit";
        const slug = slugifyLabName(slugBase, "paper-audit");
        const dest = uniqueLabDir(workspaceDir, slug);
        const out = await initFromPaperSeed(dest, body.input, {
          sources: getSources(dest),
          selectedPaper: body.selectedPaper || null,
        });
        activeDir = dest;
        sendJson(res, 200, { activeDir, manifest: out.manifest, analytics: computeCohortAnalytics(out.manifest) });
        return;
      }

      if (req.method === "GET" && path === "/api/state") {
        if (!activeDir) {
          sendJson(res, 200, { activeDir: null, manifest: null, analytics: null });
          return;
        }
        const { manifest } = await loadManifest(activeDir);
        sendJson(res, 200, { activeDir, manifest, analytics: computeCohortAnalytics(manifest) });
        return;
      }

      if (!activeDir) {
        sendJson(res, 400, { error: "No active lab investigation selected. Start from a professor or paper first." });
        return;
      }

      if (req.method === "POST" && path === "/api/authors/confirm") {
        const body = await readJsonBody(req);
        const manifest = await confirmSeedAuthors(activeDir, body.authorIds || []);
        sendJson(res, 200, { manifest, analytics: computeCohortAnalytics(manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/expand/tier1") {
        const body = await readJsonBody(req);
        const out = await expandTier1(activeDir, { sources: getSources(activeDir), maxWorks: body.maxWorks || 100 });
        sendJson(res, 200, { ...out, analytics: computeCohortAnalytics(out.manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/expand/tier2") {
        const body = await readJsonBody(req);
        const out = await expandTier2(activeDir, {
          coauthorIds: body.coauthorIds || null,
          topK: body.topK || 5,
          sources: getSources(activeDir),
        });
        sendJson(res, 200, { ...out, analytics: computeCohortAnalytics(out.manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/screen") {
        const out = await runClearinghouseScreen(activeDir, { sources: getSources(activeDir) });
        sendJson(res, 200, { ...out, analytics: computeCohortAnalytics(out.manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/fetch-pdfs") {
        const body = await readJsonBody(req);
        const out = await fetchOpenAccessPdfs(activeDir, {
          limit: Number(body.limit || 15),
          sources: getSources(activeDir),
          settingsPath,
        });
        sendJson(res, 200, { ...out, analytics: computeCohortAnalytics(out.manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/paper/upload-pdf") {
        const body = await readJsonBody(req);
        if (!body.paperId || !body.base64) {
          sendJson(res, 400, { error: "paperId and base64 PDF content are required." });
          return;
        }
        const buf = Buffer.from(String(body.base64).replace(/^data:application\/pdf;base64,/i, ""), "base64");
        const out = await attachLocalPdfToPaper(activeDir, body.paperId, buf, body.filename || "uploaded.pdf");
        sendJson(res, 200, {
          paper: out.paper,
          saved: out.saved,
          manifest: out.manifest,
          analytics: computeCohortAnalytics(out.manifest),
        });
        return;
      }

      if (req.method === "GET" && path === "/api/paper/page-image") {
        const paperId = parsed.searchParams.get("paperId") || "";
        const page = Number(parsed.searchParams.get("page") || 1);
        const { manifest, root } = await loadManifest(activeDir);
        const norm = normalizeDoi(paperId);
        const paper = (manifest.works || []).find((w) => w.id === paperId || (norm && w.doi === norm));
        if (!paper || !paper.localPdfPath) {
          sendJson(res, 404, { error: "No local PDF attached for this paper." });
          return;
        }
        const rendered = await renderPdfPageToPng(paper.localPdfPath, page, {
          outDir: join(root, STATE_DIRNAME, "pages"),
        });
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=3600" });
        res.end(rendered.buffer);
        return;
      }

      if (req.method === "POST" && path === "/api/scan") {
        const body = await readJsonBody(req);
        const out = await scanPaperWithPubBug(activeDir, body.paperId, { adapter });
        const { manifest } = await loadManifest(activeDir);
        sendJson(res, 200, { ...out, manifest, analytics: computeCohortAnalytics(manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/scan-all") {
        const body = await readJsonBody(req);
        const out = await scanAllDownloadedPapers(activeDir, {
          adapter,
          onlyUnscanned: Boolean(body.onlyUnscanned),
        });
        sendJson(res, 200, { ...out, analytics: computeCohortAnalytics(out.manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/paper/review") {
        const body = await readJsonBody(req);
        const { manifest } = await loadManifest(activeDir);
        const norm = normalizeDoi(body.paperId || "");
        const paper = (manifest.works || []).find((w) => w.id === body.paperId || (norm && w.doi === norm));
        if (!paper) {
          sendJson(res, 404, { error: "Paper not found" });
          return;
        }
        if (body.reviewStatus && VALID_REVIEW_STATUSES.includes(body.reviewStatus)) {
          paper.reviewStatus = body.reviewStatus;
        }
        if (typeof body.reviewNote === "string") paper.reviewNote = body.reviewNote;
        if (typeof body.isQuantitative === "boolean") paper.isQuantitative = body.isQuantitative;
        if (Number.isInteger(body.pageCount) && body.pageCount > 0) paper.pageCount = body.pageCount;
        await saveManifest(activeDir, manifest);

        const autoSubmit = await maybeAutoSubmitToPubBug(activeDir, paper, {
          sources: getSources(activeDir),
          settingsPath,
        });
        const fresh = await loadManifest(activeDir);
        sendJson(res, 200, {
          paper: autoSubmit?.paper || paper,
          autoSubmit: autoSubmit?.result || null,
          manifest: fresh.manifest,
          analytics: computeCohortAnalytics(fresh.manifest),
        });
        return;
      }

      if (req.method === "POST" && path === "/api/paper/exclude-homonym") {
        const body = await readJsonBody(req);
        const { manifest } = await loadManifest(activeDir);
        const ok = excludeWorkAsHomonym(manifest, body.paperId, body.reason);
        if (!ok) {
          sendJson(res, 404, { error: "Paper not found" });
          return;
        }
        await saveManifest(activeDir, manifest);
        sendJson(res, 200, { manifest, analytics: computeCohortAnalytics(manifest) });
        return;
      }

      if (req.method === "POST" && path === "/api/paper/ai-prompt") {
        const body = await readJsonBody(req);
        const { manifest } = await loadManifest(activeDir);
        const paper = (manifest.works || []).find((w) => w.id === body.paperId || w.doi === normalizeDoi(body.paperId));
        if (!paper) {
          sendJson(res, 404, { error: "Paper not found" });
          return;
        }
        sendJson(res, 200, { prompt: buildPaperVerificationPrompt(paper), backends: detectAiBackends() });
        return;
      }

      if (req.method === "POST" && path === "/api/paper/ai-verify") {
        const body = await readJsonBody(req);
        const { manifest } = await loadManifest(activeDir);
        const paper = (manifest.works || []).find((w) => w.id === body.paperId || w.doi === normalizeDoi(body.paperId));
        if (!paper) {
          sendJson(res, 404, { error: "Paper not found" });
          return;
        }
        const aiRes = await runAiVerification(paper, { backendId: body.backendId, cwd: activeDir });
        applyVerificationBundle(paper, aiRes.bundle);
        await saveManifest(activeDir, manifest);

        const autoSubmit = await maybeAutoSubmitToPubBug(activeDir, paper, {
          sources: getSources(activeDir),
          settingsPath,
        });
        const fresh = await loadManifest(activeDir);
        sendJson(res, 200, {
          paper: autoSubmit?.paper || paper,
          backend: aiRes.backend,
          autoSubmit: autoSubmit?.result || null,
          manifest: fresh.manifest,
          analytics: computeCohortAnalytics(fresh.manifest),
        });
        return;
      }

      if (req.method === "POST" && path === "/api/paper/submit-pubbug") {
        const body = await readJsonBody(req);
        const out = await submitVerifiedPaperToPubBug(activeDir, body.paperId, {
          sources: getSources(activeDir),
          apiKey: body.apiKey || "",
          allowDuplicate: Boolean(body.allowDuplicate),
          settingsPath,
        });
        sendJson(res, 200, {
          ...out,
          analytics: computeCohortAnalytics(out.manifest),
        });
        return;
      }

      if (req.method === "POST" && path === "/api/submit-pubbug-all") {
        const body = await readJsonBody(req);
        const out = await submitAllVerifiedToPubBug(activeDir, {
          sources: getSources(activeDir),
          apiKey: body.apiKey || "",
          allowDuplicate: Boolean(body.allowDuplicate),
          settingsPath,
        });
        sendJson(res, 200, {
          ...out,
          analytics: computeCohortAnalytics(out.manifest),
        });
        return;
      }

      if (req.method === "POST" && path === "/api/paper/handoff") {
        const body = await readJsonBody(req);
        const { manifest } = await loadManifest(activeDir);
        const paper = (manifest.works || []).find((w) => w.id === body.paperId || w.doi === normalizeDoi(body.paperId));
        if (!paper) {
          sendJson(res, 404, { error: "Paper not found" });
          return;
        }
        sendJson(res, 200, buildPubBugHandoffForPaper(paper));
        return;
      }

      if (req.method === "GET" && path === "/api/export/brief") {
        const { manifest } = await loadManifest(activeDir);
        res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
        res.end(generateStudentLabBriefMarkdown(manifest));
        return;
      }

      if (req.method === "GET" && path === "/api/export/report") {
        const { manifest } = await loadManifest(activeDir);
        res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
        res.end(generateSpiderReportMarkdown(manifest));
        return;
      }

      if (req.method === "GET" && path === "/api/export/html") {
        const { manifest } = await loadManifest(activeDir);
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(generateCohortTableHtml(manifest));
        return;
      }

      if (req.method === "GET" && path === "/api/export/tweets") {
        const { manifest } = await loadManifest(activeDir);
        sendJson(res, 200, {
          ...generateTweetSummary(manifest),
          markdown: generateTweetSummaryMarkdown(manifest),
        });
        return;
      }

      if (req.method === "GET" && path === "/api/export/tweets.md") {
        const { manifest } = await loadManifest(activeDir);
        res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
        res.end(generateTweetSummaryMarkdown(manifest));
        return;
      }

      if (req.method === "POST" && path === "/api/export/bundle") {
        const { manifest } = await loadManifest(activeDir);
        const outDir = join(activeDir, "exports");
        const result = await exportQueueBundle(manifest, outDir);
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: `Unknown route: ${req.method} ${path}` });
    } catch (err) {
      sendJson(res, 500, { error: String(err?.message || err) });
    }
  };
}

export async function startUiServer(options = {}) {
  const { port = DEFAULT_PORT, workspaceDir = getDefaultWorkspaceDir() } = options;
  await mkdir(workspaceDir, { recursive: true });
  const handler = createAppHandler(options);
  const server = createServer(handler);

  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(port, "127.0.0.1", () => resolvePromise());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    server,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}/`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
