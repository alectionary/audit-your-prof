import { doiPrefix, normalizeDoi, normalizeOrcid } from "../rate-limit.mjs";

const CROSSREF_BASE = "https://api.crossref.org";

export function extractCrossRefWork(item) {
  if (!item || typeof item !== "object") return null;
  const doi = normalizeDoi(item.DOI || "");
  const title = Array.isArray(item.title) ? item.title[0] || "" : item.title || "";
  const venue = Array.isArray(item["container-title"])
    ? item["container-title"][0] || ""
    : item["container-title"] || "";

  const dateParts =
    item.published?.["date-parts"]?.[0] ||
    item["published-print"]?.["date-parts"]?.[0] ||
    item["published-online"]?.["date-parts"]?.[0] ||
    item.issued?.["date-parts"]?.[0] ||
    [];
  const year = typeof dateParts[0] === "number" ? dateParts[0] : null;

  const authorships = (item.author || []).map((a) => {
    const given = String(a.given || "").trim();
    const family = String(a.family || "").trim();
    const fullName = [given, family].filter(Boolean).join(" ") || a.name || "";
    const rawAffs = (a.affiliation || []).map((af) => af?.name).filter(Boolean);
    return {
      authorId: "",
      displayName: fullName,
      rawAuthorName: fullName,
      orcid: normalizeOrcid(a.ORCID || ""),
      position: a.sequence || "",
      isCorresponding: false,
      institutions: rawAffs.map((name) => ({ id: "", name, ror: "", country: "" })),
      rawAffiliations: rawAffs,
    };
  });

  const pdfLink = (item.link || []).find((l) => /pdf/i.test(l["content-type"] || ""))?.URL || "";

  // Detect retractions, expressions of concern, and corrections/errata from CrossRef metadata
  const updates = [];
  for (const u of item["update-to"] || []) {
    updates.push({
      type: String(u.type || u.label || "update").toLowerCase(),
      label: u.label || u.type || "Update",
      doi: normalizeDoi(u.DOI || ""),
    });
  }
  const rel = item.relation || {};
  for (const key of Object.keys(rel)) {
    if (/retract|concern|correct|errat|corrigend/i.test(key)) {
      for (const entry of rel[key] || []) {
        updates.push({
          type: key.toLowerCase(),
          label: key,
          doi: normalizeDoi(entry.id || ""),
        });
      }
    }
  }
  const isRetracted = updates.some((u) => /retract/i.test(u.type) || /retract/i.test(u.label));
  const hasCorrection = updates.some((u) => /correct|errat|corrigend|concern/i.test(u.type) || /correct|errat|corrigend|concern/i.test(u.label));

  return {
    doi,
    doiPrefix: doiPrefix(doi),
    openalexId: "",
    title: title || "(Untitled work)",
    year,
    publicationDate: dateParts.length ? dateParts.join("-") : "",
    type: item.type || "",
    venue,
    publisher: item.publisher || "",
    isOa: Boolean(pdfLink),
    oaStatus: pdfLink ? "crossref_link" : "",
    oaPdfUrl: pdfLink,
    landingPageUrl: item.URL || (doi ? `https://doi.org/${doi}` : ""),
    citedByCount: Number(item["is-referenced-by-count"] || 0),
    isRetracted,
    hasCorrection,
    updates,
    retractionNote: isRetracted
      ? "CrossRef metadata records a retraction notice"
      : hasCorrection
        ? "CrossRef metadata records a correction/erratum or expression of concern"
        : "",
    authorships,
    sources: ["crossref"],
  };
}

export class CrossRefSource {
  constructor(httpClient) {
    this.http = httpClient;
  }

  async getWorkByDoi(doi) {
    const norm = normalizeDoi(doi);
    if (!norm) return null;
    const url = `${CROSSREF_BASE}/works/${encodeURIComponent(norm)}`;
    const raw = await this.http.request("crossref", url);
    return extractCrossRefWork(raw?.message);
  }

  async searchWorks({ author = "", affiliation = "", prefix = "", rows = 25 } = {}) {
    const base = prefix
      ? `${CROSSREF_BASE}/prefixes/${encodeURIComponent(prefix)}/works`
      : `${CROSSREF_BASE}/works`;
    const url = new URL(base);
    if (author) url.searchParams.set("query.author", author);
    if (affiliation) url.searchParams.set("query.affiliation", affiliation);
    url.searchParams.set("rows", String(Math.min(100, Math.max(1, rows))));
    const raw = await this.http.request("crossref", url.toString());
    return (raw?.message?.items || []).map(extractCrossRefWork).filter(Boolean);
  }
}
