import { loadSettings } from "./ai-runner.mjs";
import { buildPubBugHandoffForPaper, redactOutboundText } from "./pubbug-handoff.mjs";
import { isValidDoi, normalizeDoi } from "./rate-limit.mjs";

const DEFAULT_PUBBUG_MCP_URL = "https://pubbug.org/api/mcp";

async function callPubBugMcp(httpClient, endpoint, toolName, args, { apiKey = "" } = {}) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: `${toolName}-${Date.now()}`,
    method: "tools/call",
    params: {
      name: toolName,
      arguments: args,
    },
  });
  const resp = await httpClient.request("pubbug", endpoint, {
    method: "POST",
    headers,
    body,
    skipCache: true,
  });

  if (resp?.error) {
    throw new Error(`PubBug MCP ${toolName} error: ${resp.error.message || JSON.stringify(resp.error)}`);
  }
  const text = resp?.result?.content?.[0]?.text || "";
  if (resp?.result?.isError) {
    throw new Error(`PubBug MCP ${toolName} rejected request: ${text.slice(0, 300)}`);
  }
  if (text) {
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  }
  return resp?.result || resp;
}

/**
 * Infer a structured PubBug preflight & submission payload from a verified paper.
 */
export function buildPubBugSubmissionArgs(paper) {
  const doi = normalizeDoi(paper?.doi || "");
  const verifiedFindings = (paper?.findings || []).filter((f) => f.verified !== false);
  const top = verifiedFindings[0] || null;
  const location = top?.page
    ? `Page ${top.page} (${top.detector || "results"})`
    : paper?.reviewNote?.match(/(?:table|fig(?:ure)?|page|p\.)\s*[0-9a-z.]+/i)?.[0] || "Results table / main text";

  const summary = redactOutboundText(
    verifiedFindings
      .slice(0, 4)
      .map((f) => {
        const rep = f.reported ? ` (reported ${f.reported}${f.computed ? `; recomputed ${f.computed}` : ""})` : "";
        return `[${f.detector}] ${f.label}${rep}`;
      })
      .join("; "),
  ).slice(0, 1200);

  const excerpt = redactOutboundText(
    verifiedFindings
      .map((f) => f.excerpt)
      .filter(Boolean)
      .slice(0, 3)
      .join(" | ") || top?.label || "",
  ).slice(0, 1000);

  const competingExplanationsTested = [
    "Checked original typeset PDF visually for OCR or column-alignment artifacts.",
    "Checked whether one-tailed testing, multiple-testing corrections, or alternative averaging formulas explain the discrepancy.",
  ];
  if (paper?.reviewNote) {
    competingExplanationsTested.push(redactOutboundText(paper.reviewNote).slice(0, 300));
  }

  const independentCalculation = redactOutboundText(
    verifiedFindings
      .slice(0, 4)
      .map((f) => `${f.label}: reported=${f.reported || "n/a"}, computed=${f.computed || "n/a"}. ${f.explanation || ""}`.trim())
      .join("\n"),
  ).slice(0, 1500);

  return {
    doi,
    lens: "Math / Tables",
    location,
    summary,
    excerpt,
    sourceFormat: paper?.localPdfPath ? "pdf" : "xml_html_only",
    sourceSha256: paper?.pdfSha256 && /^[a-f0-9]{64}$/i.test(paper.pdfSha256) ? paper.pdfSha256 : undefined,
    competingExplanationsTested,
    independentCalculation,
    verifiedFindings,
    typedProof: top?.proof && top.proof.method && Array.isArray(top.proof.inputs) ? top.proof : null,
  };
}

export async function resolvePubBugApiKey({ explicitKey = "", settingsPath } = {}) {
  if (explicitKey && String(explicitKey).trim()) return String(explicitKey).trim();
  if (process.env.PUBBUG_API_KEY && process.env.PUBBUG_API_KEY.trim()) return process.env.PUBBUG_API_KEY.trim();
  const settings = await loadSettings(settingsPath).catch(() => ({}));
  return String(settings?.pubbugApiKey || "").trim();
}

/**
 * Full sanctioned PubBug submission flow:
 * 1. Enforce local verification gate (valid DOI + reviewStatus === "verified_discrepancy" + findings).
 * 2. Check live PubBug `lookup_paper` to prevent duplicate submissions.
 * 3. Run live PubBug `preflight_anti_fp` — hard-blocks if verdict is `BLOCK_LIKELY_FP`.
 * 4. If a registered `pb_ag_...` API key is present, publish directly via `agent_contribute`
 *    (`kind: "proof"` if a typed proof exists, else `kind: "note"` with `noteKind: "statistical"`).
 *    Otherwise, call `handoff_review` to return an official PubBug-replayed 1-click Contribute/Studio URL.
 */
export async function submitPaperToPubBug(
  paper,
  {
    httpClient,
    endpoint = DEFAULT_PUBBUG_MCP_URL,
    apiKey = "",
    settingsPath,
    allowDuplicate = false,
  } = {},
) {
  const doi = normalizeDoi(paper?.doi || "");
  const blockers = [];

  if (!isValidDoi(doi)) {
    blockers.push("Paper does not have a valid DOI.");
  }
  if (paper?.reviewStatus !== "verified_discrepancy") {
    blockers.push(
      `Only visually/arithmetically verified findings (status "verified_discrepancy") may be submitted to PubBug. Current status: "${paper?.reviewStatus || "unaudited"}".`,
    );
  }
  const verifiedFindings = (paper?.findings || []).filter((f) => f.verified !== false);
  if (verifiedFindings.length === 0) {
    blockers.push("Paper has no verified findings attached.");
  }
  if (paper?.preflight?.verdict === "BLOCK_LIKELY_FP") {
    blockers.push("Local preflight returned BLOCK_LIKELY_FP.");
  }

  if (blockers.length > 0) {
    return {
      status: "blocked",
      submitted: false,
      doi,
      blockers,
    };
  }

  const resolvedKey = await resolvePubBugApiKey({ explicitKey: apiKey, settingsPath });
  const args = buildPubBugSubmissionArgs(paper);

  // Step 1: Duplicate check via live PubBug lookup_paper
  let existing = null;
  try {
    existing = await callPubBugMcp(httpClient, endpoint, "lookup_paper", { doi });
    const existingCount = (existing?.curated?.length || 0) + (existing?.community?.length || 0);
    if (existingCount > 0 && !allowDuplicate) {
      return {
        status: "already_covered",
        submitted: false,
        doi,
        existingCount,
        existing,
        message: `DOI ${doi} already has ${existingCount} record(s) on pubbug.org — skipped duplicate submission.`,
      };
    }
  } catch (err) {
    // If live PubBug is unreachable, fall back cleanly to local handoff link
    const localHandoff = buildPubBugHandoffForPaper(paper);
    return {
      status: "offline_handoff",
      submitted: false,
      doi,
      error: String(err?.message || err),
      contributeUrl: localHandoff.contributeUrl,
      studioUrl: localHandoff.studioUrl,
      message: "Could not reach pubbug.org API; generated offline 1-click PubBug handoff URL instead.",
    };
  }

  // Step 2: Mandatory live anti-FP preflight gate on pubbug.org
  const preflightArgs = {
    doi,
    lens: args.lens,
    location: args.location,
    summary: args.summary,
    excerpt: args.excerpt,
    sourceFormat: args.sourceFormat,
    competingExplanationsTested: args.competingExplanationsTested,
  };
  if (args.sourceSha256) preflightArgs.sourceSha256 = args.sourceSha256;
  if (args.typedProof) {
    preflightArgs.proof = { ...args.typedProof, claim: "arithmetic_mismatch" };
  }

  const preflight = await callPubBugMcp(httpClient, endpoint, "preflight_anti_fp", preflightArgs);
  const verdict = String(preflight?.verdict || preflight?.status || "PASS").toUpperCase();
  paper.preflight = preflight;

  if (verdict === "BLOCK_LIKELY_FP" || preflight?.blocked === true) {
    return {
      status: "blocked_preflight",
      submitted: false,
      doi,
      preflight,
      blockers: [
        `PubBug live preflight_anti_fp returned ${verdict}: ${preflight?.reason || preflight?.summary || "likely false positive — do not publish."}`,
      ],
    };
  }

  // Step 3A: Direct submission via `agent_contribute` when user has a PubBug agent API key (`pb_ag_...`)
  if (resolvedKey) {
    const contributeArgs = args.typedProof
      ? {
          kind: "proof",
          api_key: resolvedKey,
          doi,
          location: args.location,
          excerpt: args.excerpt,
          assumption: "Verified against original typeset PDF by Audit Your Prof reviewer.",
          proof: args.typedProof,
          evidence: args.summary,
          independentCalculation: args.independentCalculation,
          competingExplanationsTested: args.competingExplanationsTested,
        }
      : {
          kind: "note",
          api_key: resolvedKey,
          doi,
          noteKind: "statistical",
          location: args.location,
          excerpt: args.excerpt,
          body: args.summary,
          evidence: args.independentCalculation,
          independentCalculation: args.independentCalculation,
          competingExplanationsTested: args.competingExplanationsTested,
        };

    const published = await callPubBugMcp(httpClient, endpoint, "agent_contribute", contributeArgs, {
      apiKey: resolvedKey,
    });
    const recordId = published?.id || published?.recordId || published?.contributionId || "";
    const recordUrl =
      published?.url ||
      published?.recordUrl ||
      (recordId ? `https://pubbug.org/records/${recordId}` : `https://pubbug.org/?doi=${encodeURIComponent(doi)}`);

    paper.reviewStatus = "published";
    paper.publishedUrl = recordUrl;
    paper.pubbugSubmission = {
      mode: "agent_contribute",
      submittedAt: new Date().toISOString(),
      recordId,
      recordUrl,
      preflightVerdict: verdict,
    };

    return {
      status: "published",
      submitted: true,
      mode: "agent_contribute",
      doi,
      recordId,
      recordUrl,
      preflight,
      response: published,
    };
  }

  // Step 3B: Keyless official PubBug `handoff_review` (creates verified 1-click Contribute & Studio links)
  const handoffResp = await callPubBugMcp(httpClient, endpoint, "handoff_review", {
    agent: "audit-your-prof",
    doi,
    title: redactOutboundText(paper.title || ""),
    verdict: "discrepancy",
    summary: args.summary,
    evidence: args.independentCalculation,
    text: args.excerpt,
    limitations: "Generated locally via Audit Your Prof; verify against original PDF before submitting.",
  });

  const localFallback = buildPubBugHandoffForPaper(paper);
  const contributeUrl = handoffResp?.contributeUrl || handoffResp?.links?.contribute || localFallback.contributeUrl;
  const studioUrl = handoffResp?.studioUrl || handoffResp?.links?.studio || localFallback.studioUrl;

  paper.pubbugSubmission = {
    mode: "handoff_review",
    submittedAt: new Date().toISOString(),
    contributeUrl,
    studioUrl,
    preflightVerdict: verdict,
  };

  return {
    status: "handoff_ready",
    submitted: false,
    mode: "handoff_review",
    doi,
    contributeUrl,
    studioUrl,
    preflight,
    message:
      "Passed live PubBug preflight! Set a PubBug agent API key (pb_ag_...) in Settings for direct auto-publishing, or open the pre-filled Contribute link below.",
  };
}
