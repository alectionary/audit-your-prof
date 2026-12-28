import { normalizeDoi } from "./rate-limit.mjs";

const DEFAULT_PUBBUG_MCP_URL = "https://pubbug.org/api/mcp";

/**
 * Read-only screening against the live PubBug machine-readable clearinghouse
 * (`batch_lookup`, up to 500 DOIs per call). Absence of a record is explicitly
 * marked as NOT a clean bill of health.
 */
export async function screenDoisAgainstPubBug(
  dois,
  { httpClient, endpoint = DEFAULT_PUBBUG_MCP_URL } = {},
) {
  const unique = [...new Set((dois || []).map(normalizeDoi).filter(Boolean))];
  if (unique.length === 0) {
    return {
      screenedCount: 0,
      matchedCount: 0,
      matches: {},
      status: "ok",
      disclaimer: "Absence of a clearinghouse record is NOT a clean bill of health.",
    };
  }

  const matches = {};
  let matchedCount = 0;

  try {
    for (let i = 0; i < unique.length; i += 500) {
      const batch = unique.slice(i, i + 500);
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: `batch-${i}`,
        method: "tools/call",
        params: {
          name: "batch_lookup",
          arguments: { dois: batch },
        },
      });
      const resp = await httpClient.request("pubbug", endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body,
        skipCache: true,
      });

      const contentText = resp?.result?.content?.[0]?.text || "";
      const parsed = contentText ? JSON.parse(contentText) : resp?.result || resp;
      const items = parsed?.results || parsed?.matches || parsed?.papers || [];
      if (Array.isArray(items)) {
        for (const item of items) {
          const d = normalizeDoi(item.doi || "");
          if (!d) continue;
          const total =
            Number(item.curatedCount || item.curated?.length || 0) +
            Number(item.communityCount || item.community?.length || 0) +
            Number(item.findingsCount || 0);
          if (total > 0 || item.matched || item.hasRecord) {
            matches[d] = {
              doi: d,
              curatedCount: Number(item.curatedCount || item.curated?.length || 0),
              communityCount: Number(item.communityCount || item.community?.length || 0),
              recordIds: item.recordIds || item.ids || [],
              url: item.url || `https://pubbug.org/?doi=${encodeURIComponent(d)}`,
            };
            matchedCount += 1;
          }
        }
      }
    }

    return {
      screenedCount: unique.length,
      matchedCount,
      matches,
      status: "ok",
      checkedAt: new Date().toISOString(),
      disclaimer: "Absence of a clearinghouse record is NOT a clean bill of health.",
    };
  } catch (err) {
    return {
      screenedCount: 0,
      matchedCount: 0,
      matches: {},
      status: "unavailable",
      error: String(err?.message || err),
      checkedAt: new Date().toISOString(),
      disclaimer: "PubBug clearinghouse could not be reached; run local PubBug scans instead.",
    };
  }
}
