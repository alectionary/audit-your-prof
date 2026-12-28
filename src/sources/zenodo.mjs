import { normalizeDoi } from "../rate-limit.mjs";

const ZENODO_BASE = "https://zenodo.org/api/records";

export function extractZenodoRecordId(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/zenodo\.(\d+)/i) || s.match(/records\/(\d+)/i) || s.match(/^(\d{4,12})$/);
  return m?.[1] || "";
}

export class ZenodoSource {
  constructor(httpClient) {
    this.http = httpClient;
  }

  async getRecord(idOrDoi) {
    const recId = extractZenodoRecordId(idOrDoi);
    if (!recId) return null;
    const raw = await this.http.request("zenodo", `${ZENODO_BASE}/${recId}`);
    if (!raw) return null;
    const meta = raw.metadata || {};
    const files = (raw.files || []).map((f) => ({
      filename: f.key || f.filename || "",
      size: Number(f.size || 0),
      url: f.links?.self || f.links?.download || "",
      isPdf: /\.pdf$/i.test(f.key || f.filename || ""),
    }));
    const pdfFile = files.find((f) => f.isPdf);
    return {
      recordId: String(raw.id || recId),
      doi: normalizeDoi(raw.doi || meta.doi || ""),
      conceptDoi: normalizeDoi(raw.conceptdoi || ""),
      title: meta.title || "",
      publicationDate: meta.publication_date || "",
      creators: (meta.creators || []).map((c) => ({
        name: c.name || "",
        affiliation: c.affiliation || "",
        orcid: c.orcid || "",
      })),
      pdfUrl: pdfFile?.url || "",
      files,
    };
  }
}
