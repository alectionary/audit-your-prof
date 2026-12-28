const ROR_BASE = "https://api.ror.org/v2/organizations";

export class RorSource {
  constructor(httpClient) {
    this.http = httpClient;
  }

  async resolveInstitution(query, { limit = 5 } = {}) {
    const q = String(query || "").trim();
    if (!q) return [];
    const url = new URL(ROR_BASE);
    url.searchParams.set("query", q);
    const raw = await this.http.request("ror", url.toString());
    return (raw?.items || []).slice(0, limit).map((item) => {
      const names = (item.names || []).map((n) => n.value).filter(Boolean);
      const displayName =
        (item.names || []).find((n) => (n.types || []).includes("ror_display"))?.value ||
        names[0] ||
        "";
      const loc = item.locations?.[0]?.geonames_details || {};
      return {
        ror: item.id || "",
        displayName,
        aliases: [...new Set(names)],
        city: loc.name || "",
        country: loc.country_code || "",
        domains: item.domains || [],
      };
    });
  }
}
