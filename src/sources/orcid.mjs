import { doiPrefix, normalizeDoi, normalizeOrcid } from "../rate-limit.mjs";

const ORCID_BASE = "https://pub.orcid.org/v3.0";

export class OrcidSource {
  constructor(httpClient) {
    this.http = httpClient;
  }

  async getWorks(rawOrcid) {
    const orcid = normalizeOrcid(rawOrcid);
    if (!orcid) return [];
    const url = `${ORCID_BASE}/${encodeURIComponent(orcid)}/works`;
    const raw = await this.http.request("orcid", url, {
      headers: { Accept: "application/vnd.orcid+json" },
    });
    if (!raw?.group) return [];

    const works = [];
    for (const grp of raw.group) {
      const summary = grp["work-summary"]?.[0];
      if (!summary) continue;
      const extIds = [
        ...(grp["external-ids"]?.["external-id"] || []),
        ...(summary["external-ids"]?.["external-id"] || []),
      ];
      const doiEntry = extIds.find((e) => String(e["external-id-type"] || "").toLowerCase() === "doi");
      const doi = normalizeDoi(doiEntry?.["external-id-value"] || "");
      const title = summary.title?.title?.value || "(Untitled ORCID work)";
      const yearRaw = summary["publication-date"]?.year?.value;
      const year = yearRaw ? Number(yearRaw) : null;
      const venue = summary["journal-title"]?.value || "";
      works.push({
        doi,
        doiPrefix: doiPrefix(doi),
        openalexId: "",
        title,
        year: Number.isFinite(year) ? year : null,
        publicationDate: year ? String(year) : "",
        type: summary.type || "",
        venue,
        publisher: "",
        isOa: false,
        oaStatus: "",
        oaPdfUrl: "",
        landingPageUrl: doi ? `https://doi.org/${doi}` : summary.url?.value || "",
        citedByCount: 0,
        isRetracted: false,
        authorships: [{ authorId: "", displayName: "", rawAuthorName: "", orcid, position: "", isCorresponding: false, institutions: [], rawAffiliations: [] }],
        sources: ["orcid"],
      });
    }
    return works;
  }
}
