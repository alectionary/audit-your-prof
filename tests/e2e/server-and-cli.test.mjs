import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { runCli } from "../../bin/audit-your-prof.mjs";
import { createAppHandler } from "../../src/server.mjs";

async function invokeHandler(handler, method, url, bodyObj = null) {
  const payload = bodyObj !== null ? [Buffer.from(JSON.stringify(bodyObj))] : [];
  const req = Readable.from(payload);
  req.method = method;
  req.url = url;

  let statusCode = 200;
  let headers = {};
  const chunks = [];
  const res = {
    writeHead(code, hdrs = {}) {
      statusCode = code;
      headers = hdrs;
    },
    end(data = "") {
      if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
    },
  };

  await handler(req, res);

  const text = Buffer.concat(chunks).toString("utf8");
  return {
    status: statusCode,
    headers,
    text,
    json() {
      return JSON.parse(text);
    },
  };
}

test("Local app handler serves UI, Hub Demo Lab, Brief export, and preflight-gated PubBug handoff", async () => {
  const ws = await mkdtemp(join(tmpdir(), "ayp-e2e-ws-"));
  const handler = createAppHandler({ workspaceDir: ws });
  try {
    const htmlRes = await invokeHandler(handler, "GET", "/");
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.text, /Audit Your Prof/);

    const hubRes = await invokeHandler(handler, "GET", "/api/hub/labs");
    assert.equal(hubRes.status, 200);
    assert.ok(hubRes.json().labs.some((l) => l.kind === "example"), "Demo Lab should appear in Hub");

    const clonedRes = await invokeHandler(handler, "POST", "/api/hub/clone-demo");
    assert.equal(clonedRes.status, 200);
    const cloned = clonedRes.json();
    assert.match(cloned.manifest.title, /Meridian State University/);
    assert.equal(cloned.analytics.excludedHomonymsCount, 1);

    const briefRes = await invokeHandler(handler, "GET", "/api/export/brief");
    assert.equal(briefRes.status, 200);
    assert.match(briefRes.text, /Lab Literature Due-Diligence Brief/);

    const handoffRes = await invokeHandler(handler, "POST", "/api/paper/handoff", {
      paperId: "10.99999/demo.2025.001",
    });
    assert.equal(handoffRes.status, 200);
    const handoff = handoffRes.json();
    assert.equal(handoff.ready, true);
    assert.ok(handoff.contributeUrl.startsWith("https://pubbug.org/contribute#draft="));
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("CLI status and handoff commands run cleanly on bundled Meridian Demo Lab", async () => {
  const demoDir = resolve("examples/meridian-lab-demo");
  const codeStatus = await runCli(["status", "--dir", demoDir, "--json"]);
  assert.equal(codeStatus, 0);

  const codeHandoff = await runCli(["handoff", "10.99999/demo.2025.001", "--dir", demoDir, "--json"]);
  assert.equal(codeHandoff, 0);
});
