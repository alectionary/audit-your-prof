import { isValidDoi, normalizeDoi } from "./rate-limit.mjs";

const PRIVATE_PATH_RE = /\/(?:Users|home)\/[a-zA-Z0-9._-]+\/[^\s"'`)]*/g;
const WINDOWS_PATH_RE = /[A-Za-z]:\\Users\\[^\s"'`)]*/g;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

export function redactOutboundText(raw) {
  return String(raw || "")
    .replace(PRIVATE_PATH_RE, "<local-path>")
    .replace(WINDOWS_PATH_RE, "<local-path>")
    .replace(EMAIL_RE, "<redacted-email>");
}

function toBase64Url(jsonStr) {
  return Buffer.from(jsonStr, "utf8").toString("base64url");
}

/**
 * Build a preflight-gated 1-click PubBug handoff URL for a verified DOI paper.
 * Never auto-submits; opens PubBug's Contribute form pre-filled so the human reviewer
 * can inspect, edit, and submit only confirmed true positives.
 */
export function buildPubBugHandoffForPaper(paper, { baseUrl = "https://pubbug.org" } = {}) {
  const doi = normalizeDoi(paper?.doi || "");
  const blockers = [];

  if (!isValidDoi(doi)) {
    blockers.push("Paper does not have a valid DOI.");
  }
  if (paper?.reviewStatus !== "verified_discrepancy") {
    blockers.push(
      `Paper status is "${paper?.reviewStatus || "unaudited"}". Visually verify findings on the original PDF and mark status as "verified_discrepancy" before handing off to PubBug.`,
    );
  }
  if (paper?.preflight?.verdict === "BLOCK_LIKELY_FP") {
    blockers.push("PubBug anti-false-positive preflight returned BLOCK_LIKELY_FP. Resolve or discard before submitting.");
  }
  const verifiedFindings = (paper?.findings || []).filter((f) => f.verified !== false);
  if (verifiedFindings.length === 0) {
    blockers.push("No verified findings attached to this paper.");
  }

  if (blockers.length > 0) {
    return { ready: false, doi, blockers, contributeUrl: null, studioUrl: null };
  }

  const topFinding = verifiedFindings[0];
  const summaryLines = verifiedFindings.slice(0, 6).map((f, idx) => {
    const rep = f.reported ? ` Reported: ${f.reported}.` : "";
    const comp = f.computed ? ` Recomputed: ${f.computed}.` : "";
    return `${idx + 1}. [${f.detector}] ${f.label}.${rep}${comp}`;
  });

  const draftPayload = {
    doi,
    title: redactOutboundText(paper.title || ""),
    category: topFinding.detector || "statistical_inconsistency",
    summary: redactOutboundText(
      `Verified numerical/statistical discrepancy in ${doi}: ${summaryLines.join(" ")}`,
    ).slice(0, 2000),
    evidence: redactOutboundText(
      [
        paper.reviewNote ? `Reviewer verification note: ${paper.reviewNote}` : "",
        ...verifiedFindings.slice(0, 6).map((f) => `- ${f.label}: ${f.explanation || f.excerpt || ""}`),
      ]
        .filter(Boolean)
        .join("\n"),
    ).slice(0, 4000),
    source: "audit-your-prof",
  };

  const encoded = toBase64Url(JSON.stringify(draftPayload));
  const cleanBase = baseUrl.replace(/\/+$/, "");
  return {
    ready: true,
    doi,
    blockers: [],
    payload: draftPayload,
    contributeUrl: `${cleanBase}/contribute#draft=${encoded}`,
    studioUrl: `${cleanBase}/studio#import=${encoded}`,
  };
}
