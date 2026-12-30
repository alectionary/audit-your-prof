import {
  doiPrefix,
  normalizeDoi,
  normalizeOrcid,
  shortOpenAlexId,
} from "../rate-limit.mjs";

const OPENALEX_BASE = "https://api.openalex.org";

function withApiKey(urlObj, apiKey) {
  if (apiKey) {
    urlObj.searchParams.set("api_key", apiKey);
  }
  return urlObj.toString();
}

export function extractOpenAlexWork(raw) {
  if (!raw || typeof raw !== "object") return null;
  const doi = normalizeDoi(raw.doi || raw.ids?.doi || "");
  const oaId = shortOpenAlexId(raw.id || raw.ids?.openalex || "");
  const bestOa = raw.best_oa_location || raw.primary_location || {};
  const oaPdfUrl =
    bestOa.pdf_url ||
    raw.open_access?.oa_url ||
    raw.primary_location?.pdf_url ||
    "";
  const landingPageUrl =
    raw.primary_location?.landing_page_url ||
    bestOa.landing_page_url ||
    (doi ? `https://doi.org/${doi}` : "");

  const authorships = (raw.authorships || []).map((a) => {
    const insts = (a.institutions || []).map((inst) => ({
      id: shortOpenAlexId(inst.id),
      name: inst.display_name || "",
      ror: inst.ror || "",
      country: inst.country_code || "",
    }));
    const rawAffs = Array.isArray(a.raw_affiliation_strings)
      ? a.raw_affiliation_strings.filter(Boolean)
      : [];
    return {
      authorId: shortOpenAlexId(a.author?.id || ""),
      displayName: a.author?.display_name || a.raw_author_name || "",
      rawAuthorName: a.raw_author_name || a.author?.display_name || "",
      orcid: normalizeOrcid(a.author?.orcid || a.raw_orcid || ""),
      position: a.author_position || "",
      isCorresponding: Boolean(a.is_corresponding),
      institutions: insts,
      rawAffiliations: rawAffs,
    };
  });

  const source = raw.primary_location?.source || bestOa.source || {};
  const isRetracted = Boolean(raw.is_retracted);

  return {
    doi,
    doiPrefix: doiPrefix(doi),
    openalexId: oaId,
    title: raw.display_name || raw.title || "(Untitled work)",
    year: raw.publication_year || null,
    publicationDate: raw.publication_date || "",
    type: raw.type || "",
    venue: source.display_name || "",
    publisher: source.host_organization_name || "",
    isOa: Boolean(raw.open_access?.is_oa || oaPdfUrl),
    oaStatus: raw.open_access?.oa_status || "",
    oaPdfUrl,
    hasOpenAlexPdf: Boolean(raw.has_content?.pdf),
    landingPageUrl,
    citedByCount: Number(raw.cited_by_count || 0),
    isRetracted,
    retractionNote: isRetracted ? "Flagged as retracted in OpenAlex metadata" : "",
    authorships,
    sources: ["openalex"],
  };
}

export function extractOpenAlexAuthor(raw) {
  if (!raw || typeof raw !== "object") return null;
  const affiliations = (raw.affiliations || []).map((aff) => ({
    id: shortOpenAlexId(aff.institution?.id || ""),
    name: aff.institution?.display_name || "",
    ror: aff.institution?.ror || "",
    country: aff.institution?.country_code || "",
    years: Array.isArray(aff.years) ? aff.years : [],
  }));
  const lastKnown = (raw.last_known_institutions || []).map((inst) => ({
    id: shortOpenAlexId(inst.id || ""),
    name: inst.display_name || "",
    ror: inst.ror || "",
    country: inst.country_code || "",
  }));
  return {
    id: shortOpenAlexId(raw.id || ""),
    displayName: raw.display_name || "",
    displayNameAlternatives: Array.isArray(raw.display_name_alternatives)
      ? raw.display_name_alternatives
      : [],
    orcid: normalizeOrcid(raw.orcid || raw.ids?.orcid || ""),
    worksCount: Number(raw.works_count || 0),
    citedByCount: Number(raw.cited_by_count || 0),
    affiliations,
    lastKnownInstitutions: lastKnown,
  };
}

export class OpenAlexSource {
  constructor(httpClient, { apiKey = process.env.OPENALEX_API_KEY || process.env.OPENALEXAPIKEY || "" } = {}) {
    this.http = httpClient;
    this.apiKey = apiKey;
  }

  async getWorkByDoi(doi) {
    const norm = normalizeDoi(doi);
    if (!norm) return null;
    const url = new URL(`${OPENALEX_BASE}/works/${encodeURIComponent(`https://doi.org/${norm}`)}`);
    const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
    return extractOpenAlexWork(raw);
  }

  async getWorkByPmid(pmid) {
    const digits = String(pmid || "").replace(/\D+/g, "");
    if (!digits) return null;
    const url = new URL(`${OPENALEX_BASE}/works/pmid:${encodeURIComponent(digits)}`);
    const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
    return extractOpenAlexWork(raw);
  }

  async getWorkByPmcid(pmcid) {
    const cleaned = String(pmcid || "").trim().toUpperCase();
    const match = cleaned.match(/PMC\d+/);
    if (!match) return null;
    const url = new URL(`${OPENALEX_BASE}/works/pmcid:${encodeURIComponent(match[0])}`);
    const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
    return extractOpenAlexWork(raw);
  }

  async searchWorksByTitle(title, { perPage = 5 } = {}) {
    const q = String(title || "").trim();
    if (!q) return [];
    const url = new URL(`${OPENALEX_BASE}/works`);
    url.searchParams.set("search", q);
    url.searchParams.set("per-page", String(perPage));
    const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
    return (raw?.results || []).map(extractOpenAlexWork).filter(Boolean);
  }

  async resolveAuthors(name, { perPage = 10 } = {}) {
    const q = String(name || "").trim();
    if (!q) return [];
    const url = new URL(`${OPENALEX_BASE}/authors`);
    url.searchParams.set("search", q);
    url.searchParams.set("per-page", String(perPage));
    const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
    return (raw?.results || []).map(extractOpenAlexAuthor).filter(Boolean);
  }

  async getAuthorsByIds(ids) {
    const clean = [...new Set((ids || []).map(shortOpenAlexId).filter(Boolean))];
    if (clean.length === 0) return [];
    const url = new URL(`${OPENALEX_BASE}/authors`);
    url.searchParams.set("filter", `ids.openalex:${clean.join("|")}`);
    url.searchParams.set("per-page", String(Math.min(50, clean.length)));
    const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
    return (raw?.results || []).map(extractOpenAlexAuthor).filter(Boolean);
  }

  async resolveInstitutions(name, { perPage = 8 } = {}) {
    const q = String(name || "").trim();
    if (!q) return [];
    const url = new URL(`${OPENALEX_BASE}/institutions`);
    url.searchParams.set("search", q);
    url.searchParams.set("per-page", String(perPage));
    const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
    return (raw?.results || []).map((inst) => ({
      id: shortOpenAlexId(inst.id),
      displayName: inst.display_name || "",
      ror: inst.ror || "",
      country: inst.country_code || "",
      worksCount: Number(inst.works_count || 0),
    }));
  }

  async getWorksByAuthorIds(authorIds, { perPage = 100, maxPages = 2 } = {}) {
    const clean = [...new Set((authorIds || []).map(shortOpenAlexId).filter(Boolean))];
    if (clean.length === 0) return [];
    const results = [];
    for (let page = 1; page <= maxPages; page++) {
      const url = new URL(`${OPENALEX_BASE}/works`);
      url.searchParams.set("filter", `authorships.author.id:${clean.join("|")}`);
      url.searchParams.set("sort", "publication_year:desc");
      url.searchParams.set("per-page", String(perPage));
      url.searchParams.set("page", String(page));
      const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
      const batch = (raw?.results || []).map(extractOpenAlexWork).filter(Boolean);
      results.push(...batch);
      if (batch.length < perPage) break;
    }
    return results;
  }

  async getWorksByInstitution(institutionId, { searchAuthor = "", perPage = 50 } = {}) {
    const clean = shortOpenAlexId(institutionId);
    if (!clean) return [];
    const url = new URL(`${OPENALEX_BASE}/works`);
    url.searchParams.set("filter", `authorships.institutions.id:${clean}`);
    if (searchAuthor) {
      url.searchParams.set("search", searchAuthor);
    }
    url.searchParams.set("sort", "publication_year:desc");
    url.searchParams.set("per-page", String(perPage));
    const raw = await this.http.request("openalex", withApiKey(url, this.apiKey));
    return (raw?.results || []).map(extractOpenAlexWork).filter(Boolean);
  }
}
