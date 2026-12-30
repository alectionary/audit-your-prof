import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { createEmptyManifest, saveManifest, upsertWorks } from "../../src/manifest.mjs";
import { attachLocalPdfToPaper, scanAllDownloadedPapers } from "../../src/orchestrator.mjs";
import { createAppHandler } from "../../src/server.mjs";
import { fetchOpenAccessPdf } from "../../src/sources/pdf-fetcher.mjs";

const SAMPLE_PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n".repeat(4));

async function invokeHandler(handler, method, url, bodyObj = null) {
  const payload = bodyObj !== null ? [Buffer.from(JSON.stringify(bodyObj))] : [];
  const req = Readable.from(payload);
  req.method = method;
  req.url = url;
  let statusCode = 200;
  const chunks = [];
  const res = {
    writeHead(code) { statusCode = code; },
    end(data = "") { if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data))); },
  };
  await handler(req, res);
  const text = Buffer.concat(chunks).toString("utf8");
  return { status: statusCode, text, json: () => JSON.parse(text) };
}

test("fetchOpenAccessPdf falls back to Europe PMC when primary OA publisher URL fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ayp-epmc-"));
  try {
    const mockHttp = {
      async request(service, url) {
        if (url.includes("publisher-403.example")) {
          throw new Error("pdf HTTP 403: Forbidden");
        }
        if (url.includes("ebi.ac.uk/europepmc")) {
          return {
            resultList: {
              result: [
                {
                  pmcid: "PMC9999999",
                  isOpenAccess: "Y",
                  fullTextUrlList: {
                    fullTextUrl: [
                      { documentStyle: "pdf", url: "https://europepmc.org/backend/ptpmcrender.fcgi?accid=PMC9999999&blobtype=pdf" },
                    ],
                  },
                },
              ],
            },
          };
        }
        if (url.includes("europepmc.org/backend/ptpmcrender.fcgi")) {
          return SAMPLE_PDF;
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    };
    const res = await fetchOpenAccessPdf("https://publisher-403.example/paper.pdf", {
      destDir: dir,
      doi: "10.1234/epmc-test",
      httpClient: mockHttp,
    });
    assert.equal(res.source, "europepmc_fallback");
    assert.equal(res.isPdf, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fetchOpenAccessPdf falls back to authenticated OpenAlex Content API without leaking api_key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ayp-oa-content-"));
  const fakeKey = "oa_demo_secret_9876";
  try {
    let sawContentAuth = false;
    const mockHttp = {
      async request(_service, url) {
        if (url.includes("publisher-403.example")) {
          throw new Error("pdf HTTP 403: Forbidden");
        }
        if (url.includes("ebi.ac.uk/europepmc")) {
          return { resultList: { result: [] } };
        }
        if (url.includes("content.openalex.org/works/W1234567890.pdf")) {
          assert.ok(url.includes(`api_key=${fakeKey}`));
          sawContentAuth = true;
          return SAMPLE_PDF;
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    };
    const res = await fetchOpenAccessPdf("https://publisher-403.example/paper.pdf", {
      destDir: dir,
      doi: "10.1234/oa-content-test",
      openalexId: "W1234567890",
      openalexApiKey: fakeKey,
      httpClient: mockHttp,
    });
    assert.equal(sawContentAuth, true);
    assert.equal(res.source, "openalex_content_fallback");
    assert.equal(res.isPdf, true);
    assert.equal(res.resolvedUrl, "https://content.openalex.org/works/W1234567890.pdf");
    assert.ok(!res.resolvedUrl.includes(fakeKey));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("attachLocalPdfToPaper, batch scanAllDownloadedPapers, and auto-submit on review work end-to-end", async () => {
  const ws = await mkdtemp(join(tmpdir(), "ayp-batch-"));
  const settingsPath = join(ws, "settings.json");
  try {
    const m = createEmptyManifest({ title: "Batch Lab", mode: "author" });
    upsertWorks(m, [
      { doi: "10.99999/paywalled.1", title: "Paywalled Study", year: 2025, tier: "tier1", isOa: false },
    ]);
    await saveManifest(ws, m);

    // Reject non-PDF upload
    await assert.rejects(
      () => attachLocalPdfToPaper(ws, "10.99999/paywalled.1", Buffer.from("<html>paywall</html>"), "bad.pdf"),
      /not a valid PDF/i,
    );

    // Accept valid PDF upload
    const attached = await attachLocalPdfToPaper(ws, "10.99999/paywalled.1", SAMPLE_PDF, "library.pdf");
    assert.ok(attached.paper.localPdfPath.endsWith(".pdf"));

    // Batch scan with mock PubBug adapter
    const fakeAdapter = {
      async getEngineInfo() { return { available: true, pubbugVersion: "test" }; },
      async verifyFile() {
        return {
          exitCode: 1,
          report: {
            statChecks: [
              { id: "s1", detector: "statcheck", severity: "HIGH", label: "p mismatch", reported: ".01", computed: ".30" },
            ],
          },
        };
      },
      async preflightFile() {
        return { exitCode: 0, preflight: { verdict: "PASS" } };
      },
    };
    const batch = await scanAllDownloadedPapers(ws, { adapter: fakeAdapter });
    assert.equal(batch.scanned.length, 1);
    assert.equal(batch.scanned[0].findingsCount, 1);

    // Test server settings + auto-submit on POST /api/paper/review
    const mcpCalls = [];
    const handler = createAppHandler({
      initialDir: ws,
      workspaceDir: ws,
      settingsPath,
      pubbugAdapter: fakeAdapter,
      sourcesFactory: () => ({
        http: {
          async request(_service, _url, opts) {
            const p = JSON.parse(opts.body);
            mcpCalls.push(p.params.name);
            if (p.params.name === "lookup_paper") {
              return { result: { content: [{ text: JSON.stringify({ curated: [], community: [] }) }] } };
            }
            if (p.params.name === "preflight_anti_fp") {
              return { result: { content: [{ text: JSON.stringify({ verdict: "PASS" }) }] } };
            }
            if (p.params.name === "agent_contribute") {
              return { result: { content: [{ text: JSON.stringify({ id: "C-4242", url: "https://pubbug.org/records/C-4242" }) }] } };
            }
            throw new Error(`Unexpected tool ${p.params.name}`);
          },
        },
      }),
    });

    const defaultSettings = await invokeHandler(handler, "GET", "/api/settings");
    assert.equal(defaultSettings.status, 200);
    assert.equal(defaultSettings.json().autoSubmitToPubBug, true);

    const saveSet = await invokeHandler(handler, "POST", "/api/settings", {
      pubbugApiKey: "pb_ag_demo_secret_1234",
      openalexApiKey: "oa_demo_secret_5678",
      autoSubmitToPubBug: true,
    });
    assert.equal(saveSet.status, 200);
    assert.equal(saveSet.json().autoSubmitToPubBug, true);
    assert.equal(saveSet.json().hasPubBugApiKey, true);
    assert.equal(saveSet.json().hasOpenAlexApiKey, true);
    assert.ok(!saveSet.text.includes("oa_demo_secret_5678"));

    const htmlRes = await invokeHandler(handler, "GET", "/api/export/html");
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.text, /Cohort Verification Summary/);
    assert.match(htmlRes.text, /DOI Coverage Waterfall/);

    const rev = await invokeHandler(handler, "POST", "/api/paper/review", {
      paperId: "10.99999/paywalled.1",
      reviewStatus: "verified_discrepancy",
      reviewNote: "Verified Table 1 visually on p. 4",
    });
    assert.equal(rev.status, 200);
    const revJson = rev.json();
    assert.equal(revJson.autoSubmit.status, "published");
    assert.equal(revJson.autoSubmit.recordUrl, "https://pubbug.org/records/C-4242");
    assert.deepEqual(mcpCalls, ["lookup_paper", "preflight_anti_fp", "agent_contribute"]);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});
