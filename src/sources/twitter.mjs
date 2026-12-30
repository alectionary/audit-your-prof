import {
  assertSafePublicUrl,
  extractDoiFromTextOrUrl,
  isValidDoi,
  normalizeDoi,
} from "../rate-limit.mjs";

const TWEET_HOSTS = new Set([
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "m.twitter.com",
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "m.x.com",
  "fxtwitter.com",
  "www.fxtwitter.com",
  "vxtwitter.com",
  "www.vxtwitter.com",
  "fixupx.com",
  "www.fixupx.com",
  "fixvx.com",
  "www.fixvx.com",
]);

const SKIP_INSPECT_HOSTS = new Set([
  ...TWEET_HOSTS,
  "pic.twitter.com",
  "pbs.twimg.com",
  "video.twimg.com",
  "youtube.com",
  "www.youtube.com",
  "youtu.be",
  "instagram.com",
  "www.instagram.com",
  "tiktok.com",
  "www.tiktok.com",
  "facebook.com",
  "www.facebook.com",
  "bsky.app",
]);

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
const DOI_GLOBAL_RE = /10\.\d{4,9}\/[-._;()/:a-z0-9]+/gi;
const ARXIV_URL_RE = /arxiv\.org\/(?:abs|pdf|html|e-print)\/((?:\d{4}\.\d{4,5}|[a-z-]+\/\d{7})(?:v\d+)?)(?:\.pdf)?/gi;
const ARXIV_TEXT_RE = /\barxiv\s*:\s*(\d{4}\.\d{4,5}|[a-z-]+\/\d{7})(?:v\d+)?\b/gi;
const PMID_URL_RE = /(?:pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pubmed)\/(\d{5,9})\b/gi;
const PMID_TEXT_RE = /\bPMID\s*[:#]?\s*(\d{5,9})\b/gi;
const PMCID_URL_RE = /(?:pmc\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pmc)\/articles\/(PMC\d{5,9})\b/gi;
const PMCID_TEXT_RE = /\b(PMC\d{6,9})\b/g;
const ZENODO_URL_RE = /zenodo\.org\/records?\/(\d{4,12})\b/gi;
const SSRN_URL_RE = /ssrn\.com\/[^\s]*abstract(?:_id)?=(\d{5,10})\b/gi;
const NATURE_URL_RE = /nature\.com\/articles\/([a-z0-9-]+)(?:[/?#\s]|$)/gi;
const PSYARXIV_URL_RE = /(?:psyarxiv\.com|osf\.io\/preprints\/psyarxiv)\/([a-z0-9]{5,10})\b/gi;
const SOCARXIV_URL_RE = /(?:socarxiv\.org|osf\.io\/preprints\/socarxiv)\/([a-z0-9]{5,10})\b/gi;
const UNT_ARK_RE = /ark:\/67531\/(metadc\d+)/gi;

function stripTrailingPunct(url) {
  return String(url || "").trim().replace(/[.,;:!?)\]}'"]+$/, "");
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function cleanDoiCandidate(raw) {
  let candidate = String(raw || "")
    .trim()
    .replace(/\/(?:full|download|pdf|content|view|abstract|epdf|html)(?:\.pdf)?$/i, "")
    .replace(/\.(?:full|abstract|pdf|html)$/i, "")
    .replace(/[.,;:!?)\]}'"]+$/, "")
    .replace(/\/+$/, "");
  if (/^10\.1101\//i.test(candidate)) {
    candidate = candidate.replace(/v\d+$/i, "");
  }
  return isValidDoi(candidate) ? normalizeDoi(candidate) : "";
}

/**
 * Parse a Twitter / X status URL into { id, handle, canonicalUrl }.
 * Returns null if the input is not a tweet status URL.
 */
export function parseTweetUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!TWEET_HOSTS.has(host)) return null;

  const path = parsed.pathname.replace(/\/+$/, "");
  // Matches: /<user>/status/<id>, /i/web/status/<id>, /i/status/<id>, /<user>/statuses/<id>
  const m = path.match(/^\/(?:i\/web|i|([A-Za-z0-9_]{1,32}))\/status(?:es)?\/(\d{6,25})(?:\/.*)?$/i);
  if (!m) return null;

  const handle = m[1] ? m[1] : "";
  const id = m[2];
  const canonicalUrl = handle
    ? `https://x.com/${handle}/status/${id}`
    : `https://x.com/i/status/${id}`;
  return { id, handle, canonicalUrl };
}

export function isTweetUrl(input) {
  return Boolean(parseTweetUrl(input));
}

export function computeSyndicationToken(tweetId) {
  const n = Number(tweetId);
  if (!Number.isFinite(n)) return "1";
  return ((n / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "") || "1";
}

export function extractUrlsFromText(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || "").matchAll(URL_RE)) {
    const u = stripTrailingPunct(m[0]);
    if (u && !seen.has(u)) {
      seen.add(u);
      out.push(u);
    }
  }
  return out;
}

/**
 * Extract all paper identifiers (DOI, arXiv, PMID, PMCID, Zenodo, SSRN, Nature, PsyArXiv, SocArXiv, UNT ARK)
 * from an arbitrary text string or URL.
 */
export function extractPaperIdentifiersFromString(textOrUrl, { sourceUrl = "", foundIn = "input" } = {}) {
  const str = String(textOrUrl || "");
  if (!str) return [];

  const refs = [];
  const seenKeys = new Set();
  const pushRef = (ref) => {
    const key = ref.doi ? `doi:${ref.doi}` : `${ref.type}:${String(ref.id).toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    refs.push({
      type: ref.type,
      id: ref.id,
      doi: ref.doi || "",
      pmid: ref.pmid || "",
      pmcid: ref.pmcid || "",
      arxivId: ref.arxivId || "",
      sourceUrl: ref.sourceUrl || sourceUrl || "",
      foundIn,
    });
  };

  // 1. Direct DOIs (including URL-embedded DOIs)
  const singleDoi = extractDoiFromTextOrUrl(str);
  if (singleDoi && !/\s/.test(str.trim())) {
    pushRef({ type: "doi", id: singleDoi, doi: singleDoi });
  }
  for (const m of str.matchAll(DOI_GLOBAL_RE)) {
    const doi = cleanDoiCandidate(m[0]);
    if (doi) pushRef({ type: "doi", id: doi, doi });
  }

  // 2. UNT ARK identifiers
  for (const m of str.matchAll(UNT_ARK_RE)) {
    const doi = `10.12794/${m[1].toLowerCase()}`;
    pushRef({ type: "doi", id: doi, doi });
  }

  // 3. arXiv URLs & text identifiers (modern YYYY.NNNNN map to DOI 10.48550/arXiv.<id>)
  for (const re of [ARXIV_URL_RE, ARXIV_TEXT_RE]) {
    for (const m of str.matchAll(re)) {
      const rawId = m[1].replace(/v\d+$/i, "");
      const doi = `10.48550/arxiv.${rawId.toLowerCase()}`;
      pushRef({ type: "arxiv", id: rawId, doi, arxivId: rawId });
    }
  }

  // 4. Zenodo record URLs
  for (const m of str.matchAll(ZENODO_URL_RE)) {
    const doi = `10.5281/zenodo.${m[1]}`;
    pushRef({ type: "doi", id: doi, doi });
  }

  // 5. SSRN abstract URLs
  for (const m of str.matchAll(SSRN_URL_RE)) {
    const doi = `10.2139/ssrn.${m[1]}`;
    pushRef({ type: "doi", id: doi, doi });
  }

  // 6. Nature article URLs (e.g., nature.com/articles/s41586-024-07123-4 -> 10.1038/s41586-024-07123-4)
  for (const m of str.matchAll(NATURE_URL_RE)) {
    const slug = m[1];
    if (slug && /[0-9]/.test(slug) && !/^(?:news|collections|subjects)$/i.test(slug)) {
      const doi = `10.1038/${slug.toLowerCase()}`;
      pushRef({ type: "doi", id: doi, doi });
    }
  }

  // 7. PsyArXiv / SocArXiv URLs
  for (const m of str.matchAll(PSYARXIV_URL_RE)) {
    const doi = `10.31234/osf.io/${m[1].toLowerCase()}`;
    pushRef({ type: "doi", id: doi, doi });
  }
  for (const m of str.matchAll(SOCARXIV_URL_RE)) {
    const doi = `10.31235/osf.io/${m[1].toLowerCase()}`;
    pushRef({ type: "doi", id: doi, doi });
  }

  // 8. PubMed PMIDs
  for (const re of [PMID_URL_RE, PMID_TEXT_RE]) {
    for (const m of str.matchAll(re)) {
      pushRef({ type: "pmid", id: m[1], pmid: m[1] });
    }
  }

  // 9. PubMed Central PMCIDs
  for (const re of [PMCID_URL_RE, PMCID_TEXT_RE]) {
    for (const m of str.matchAll(re)) {
      const pmcid = m[1].toUpperCase();
      pushRef({ type: "pmcid", id: pmcid, pmcid });
    }
  }

  return refs;
}

/**
 * Extract paper identifiers from a publisher or aggregator landing page HTML
 * (meta tags such as citation_doi, dc.identifier, prism.doi, citation_pmid, JSON-LD).
 */
export function extractPaperIdentifiersFromHtml(html, sourceUrl = "", foundIn = "landing_page") {
  const raw = String(html || "");
  if (!raw) return [];

  // Restrict regex scanning to the first 200 KB to stay fast on huge HTML pages
  const head = raw.slice(0, 200_000);
  const metaMatches = [];

  // Match <meta ...> tags carrying scholarly citation metadata
  for (const tagMatch of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = tagMatch[0];
    const nameMatch = tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i);
    const contentMatch = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i);
    if (!nameMatch || !contentMatch) continue;
    const key = nameMatch[1].toLowerCase();
    const val = decodeHtmlEntities(contentMatch[1]).trim();
    if (!val) continue;

    if (
      key === "citation_doi" ||
      key === "prism.doi" ||
      key === "dc.identifier" ||
      key === "dc.identifier.doi" ||
      key === "bepress_citation_doi" ||
      key === "citation_pdf_url" ||
      key === "citation_fulltext_html_url" ||
      key === "citation_pmid" ||
      key === "citation_arxiv_id"
    ) {
      if (key === "citation_pmid" && /^\d{5,9}$/.test(val)) {
        metaMatches.push(`PMID:${val}`);
      } else if (key === "citation_arxiv_id") {
        metaMatches.push(`arXiv:${val}`);
      } else {
        metaMatches.push(val);
      }
    }
  }

  // Also check canonical/doi links and JSON-LD "doi" / "sameAs" values
  for (const m of head.matchAll(/<link\b[^>]*rel\s*=\s*["']canonical["'][^>]*href\s*=\s*["']([^"']+)["']/gi)) {
    metaMatches.push(decodeHtmlEntities(m[1]));
  }
  for (const m of head.matchAll(/"(?:doi|sameAs|@id)"\s*:\s*"([^"]+)"/gi)) {
    if (/10\.\d{4,9}\/|doi\.org|arxiv\.org|pubmed/i.test(m[1])) {
      metaMatches.push(decodeHtmlEntities(m[1]));
    }
  }

  const refs = [];
  const seen = new Set();
  for (const candidate of metaMatches) {
    for (const ref of extractPaperIdentifiersFromString(candidate, { sourceUrl, foundIn })) {
      const key = ref.doi ? `doi:${ref.doi}` : `${ref.type}:${String(ref.id).toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        refs.push(ref);
      }
    }
  }

  // Fallback: check explicit doi.org links in the page head/top body
  if (refs.length === 0) {
    for (const m of head.matchAll(/https?:\/\/(?:dx\.)?doi\.org\/(10\.\d{4,9}\/[-._;()/:a-z0-9]+)/gi)) {
      const doi = cleanDoiCandidate(m[1]);
      if (doi && !seen.has(`doi:${doi}`)) {
        seen.add(`doi:${doi}`);
        refs.push({
          type: "doi",
          id: doi,
          doi,
          pmid: "",
          pmcid: "",
          arxivId: "",
          sourceUrl,
          foundIn,
        });
      }
    }
  }

  return refs;
}

function normalizeFxTweet(t, fallbackUrl = "") {
  if (!t || typeof t !== "object") return null;
  const urls = [];
  const seen = new Set();
  const addUrl = (u) => {
    const clean = stripTrailingPunct(u);
    if (clean && /^https?:\/\//i.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      urls.push(clean);
    }
  };

  for (const facet of t.raw_text?.facets || []) {
    if (facet.replacement) addUrl(facet.replacement);
    if (facet.original) addUrl(facet.original);
  }
  for (const u of extractUrlsFromText(t.text || "")) addUrl(u);
  if (t.media?.external?.url) addUrl(t.media.external.url);
  if (t.article?.url) addUrl(t.article.url);

  // Extract URLs from X Articles rich text if present
  for (const block of t.article?.content?.blocks || []) {
    for (const u of extractUrlsFromText(block.text || "")) addUrl(u);
  }
  for (const ent of Object.values(t.article?.content?.entityMap || {})) {
    if (ent?.value?.data?.url) addUrl(ent.value.data.url);
  }

  const mediaUrls = [
    ...(t.media?.photos || []).map((p) => p?.url).filter(Boolean),
    ...(t.media?.all || []).filter((m) => m?.type === "photo" && m?.url).map((m) => m.url),
  ];

  const articleText = (t.article?.content?.blocks || [])
    .map((b) => b.text)
    .filter(Boolean)
    .join("\n");

  return {
    id: String(t.id || ""),
    url: t.url || fallbackUrl,
    provider: "fxtwitter",
    authorName: t.author?.name || "",
    authorHandle: t.author?.screen_name || "",
    createdAt: t.created_at || "",
    text: articleText ? `${t.text || ""}\n${t.article?.title || ""}\n${articleText}`.trim() : String(t.text || ""),
    urls,
    mediaUrls: [...new Set(mediaUrls)],
    cardTitle: t.article?.title || "",
    cardDescription: t.article?.preview_text || "",
    quotedTweet: t.quote ? normalizeFxTweet(t.quote) : null,
  };
}

function normalizeSyndicationTweet(t, fallbackUrl = "") {
  if (!t || typeof t !== "object" || (!t.text && !t.id_str)) return null;
  const urls = [];
  const seen = new Set();
  const addUrl = (u) => {
    const clean = stripTrailingPunct(u);
    if (clean && /^https?:\/\//i.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      urls.push(clean);
    }
  };

  for (const u of t.entities?.urls || []) {
    if (u?.expanded_url) addUrl(u.expanded_url);
    else if (u?.url) addUrl(u.url);
  }
  const bv = t.card?.binding_values || {};
  if (bv.card_url?.string_value) addUrl(bv.card_url.string_value);
  if (bv.website_dest_url?.string_value) addUrl(bv.website_dest_url.string_value);
  for (const u of extractUrlsFromText(t.text || "")) addUrl(u);

  const mediaUrls = [
    ...(t.photos || []).map((p) => p?.url).filter(Boolean),
    ...(t.mediaDetails || []).map((m) => m?.media_url_https).filter(Boolean),
  ];

  const handle = t.user?.screen_name || "";
  const id = String(t.id_str || t.id || "");
  return {
    id,
    url: handle && id ? `https://x.com/${handle}/status/${id}` : fallbackUrl,
    provider: "syndication",
    authorName: t.user?.name || "",
    authorHandle: handle,
    createdAt: t.created_at || "",
    text: String(t.text || ""),
    urls,
    mediaUrls: [...new Set(mediaUrls)],
    cardTitle: bv.title?.string_value || "",
    cardDescription: bv.description?.string_value || "",
    quotedTweet: t.quoted_tweet ? normalizeSyndicationTweet(t.quoted_tweet) : null,
  };
}

function normalizeVxTweet(t, fallbackUrl = "") {
  if (!t || typeof t !== "object" || (!t.text && !t.tweetID)) return null;
  const urls = extractUrlsFromText(t.text || "");
  return {
    id: String(t.tweetID || ""),
    url: t.tweetURL || fallbackUrl,
    provider: "vxtwitter",
    authorName: t.user_name || "",
    authorHandle: t.user_screen_name || "",
    createdAt: t.date || "",
    text: String(t.text || ""),
    urls,
    mediaUrls: Array.isArray(t.mediaURLs) ? t.mediaURLs.filter(Boolean) : [],
    cardTitle: "",
    cardDescription: "",
    quotedTweet: t.qrt ? normalizeVxTweet(t.qrt) : null,
  };
}

function normalizeOembedTweet(raw, parsed) {
  if (!raw || typeof raw !== "object" || !raw.html) return null;
  const html = String(raw.html || "");
  const urls = [];
  const seen = new Set();
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const u = decodeHtmlEntities(m[1]);
    if (/^https?:\/\//i.test(u) && !/twitter\.com\/[^/]+\/status\//i.test(u) && !seen.has(u)) {
      seen.add(u);
      urls.push(u);
    }
  }
  const plainText = decodeHtmlEntities(html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  const handleMatch = String(raw.author_url || "").match(/(?:twitter\.com|x\.com)\/([A-Za-z0-9_]+)/i);
  return {
    id: parsed.id,
    url: raw.url || parsed.canonicalUrl,
    provider: "oembed",
    authorName: raw.author_name || "",
    authorHandle: handleMatch?.[1] || parsed.handle || "",
    createdAt: "",
    text: plainText,
    urls,
    mediaUrls: [],
    cardTitle: "",
    cardDescription: "",
    quotedTweet: null,
  };
}

export class TwitterSource {
  constructor(httpClient) {
    this.http = httpClient;
  }

  async fetchTweet(tweetUrlOrId) {
    const parsed = typeof tweetUrlOrId === "string"
      ? (parseTweetUrl(tweetUrlOrId) || (/^\d{6,25}$/.test(tweetUrlOrId.trim())
        ? { id: tweetUrlOrId.trim(), handle: "", canonicalUrl: `https://x.com/i/status/${tweetUrlOrId.trim()}` }
        : null))
      : tweetUrlOrId;

    if (!parsed?.id) {
      throw new Error(`Not a valid Twitter/X status URL: ${tweetUrlOrId}`);
    }

    const errors = [];

    // 1. FxTwitter public JSON API (includes expanded URLs, quotes, and X Articles)
    try {
      const fxPath = parsed.handle ? `${parsed.handle}/status/${parsed.id}` : `status/${parsed.id}`;
      const raw = await this.http.request("twitter", `https://api.fxtwitter.com/${fxPath}`, {
        cacheTtlMs: 3600 * 1000,
      });
      const norm = normalizeFxTweet(raw?.tweet, parsed.canonicalUrl);
      if (norm) return norm;
    } catch (err) {
      errors.push(`fxtwitter: ${err?.message || err}`);
    }

    // 2. Official Twitter Syndication embed JSON API
    try {
      const token = computeSyndicationToken(parsed.id);
      const url = `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(parsed.id)}&lang=en&token=${encodeURIComponent(token)}`;
      const raw = await this.http.request("twitter", url, { cacheTtlMs: 3600 * 1000 });
      const norm = normalizeSyndicationTweet(raw, parsed.canonicalUrl);
      if (norm) return norm;
    } catch (err) {
      errors.push(`syndication: ${err?.message || err}`);
    }

    // 3. VxTwitter public JSON API
    try {
      const vxPath = parsed.handle ? `${parsed.handle}/status/${parsed.id}` : `Twitter/status/${parsed.id}`;
      const raw = await this.http.request("twitter", `https://api.vxtwitter.com/${vxPath}`, {
        cacheTtlMs: 3600 * 1000,
      });
      const norm = normalizeVxTweet(raw, parsed.canonicalUrl);
      if (norm) return norm;
    } catch (err) {
      errors.push(`vxtwitter: ${err?.message || err}`);
    }

    // 4. Official publish.twitter.com oEmbed API
    try {
      const url = `https://publish.twitter.com/oembed?url=${encodeURIComponent(parsed.canonicalUrl)}&omit_script=true`;
      const raw = await this.http.request("twitter", url, { cacheTtlMs: 3600 * 1000 });
      const norm = normalizeOembedTweet(raw, parsed);
      if (norm) return norm;
    } catch (err) {
      errors.push(`oembed: ${err?.message || err}`);
    }

    throw new Error(
      `Could not fetch tweet ${parsed.canonicalUrl} (tweet may be private, deleted, or rate-limited). Attempts: ${errors.join("; ")}`,
    );
  }

  /**
   * Resolve an Elsevier / ScienceDirect PII URL via CrossRef filter=alternative-id:<PII>
   * so bot-protected ScienceDirect pages still yield their exact canonical DOI.
   */
  async resolveScienceDirectPii(rawUrl, { foundIn = "landing_page" } = {}) {
    const m = String(rawUrl || "").match(
      /sciencedirect\.com\/science\/article\/(?:abs\/|p\/)?pii\/([A-Z0-9]{10,24})/i,
    );
    if (!m) return [];
    const pii = m[1].toUpperCase();
    const fetchImpl = this.http?.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== "function") return [];

    if (typeof this.http?._pace === "function") {
      await this.http._pace("crossref");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const resp = await fetchImpl(
        `https://api.crossref.org/works?filter=alternative-id:${encodeURIComponent(pii)}&rows=1`,
        {
          method: "GET",
          headers: {
            "User-Agent": this.http?.userAgent || "audit-your-prof/0.1.0",
            Accept: "application/json",
          },
          signal: controller.signal,
        },
      );
      clearTimeout(timer);
      if (!resp.ok) return [];
      const data = await resp.json().catch(() => null);
      const rawDoi = data?.message?.items?.[0]?.DOI;
      const doi = cleanDoiCandidate(rawDoi || "");
      if (!doi) return [];
      return [{ type: "doi", id: doi, doi, sourceUrl: rawUrl, foundIn }];
    } catch {
      clearTimeout(timer);
      return [];
    }
  }

  /**
   * Safely follow redirects for a public URL (e.g., t.co shortlink or publisher page)
   * and inspect both the final URL and HTML metadata tags for scholarly identifiers.
   */
  async inspectUrlForPapers(rawUrl, { foundIn = "landing_page" } = {}) {
    const clean = stripTrailingPunct(rawUrl);
    let parsed;
    try {
      parsed = assertSafePublicUrl(clean);
    } catch {
      return { finalUrl: clean, papers: [] };
    }

    // Resolve ScienceDirect PII URLs directly via CrossRef alternative-id (avoids 403 scraping blocks)
    const piiDirect = await this.resolveScienceDirectPii(clean, { foundIn });
    if (piiDirect.length > 0) {
      return { finalUrl: clean, papers: piiDirect };
    }

    // Skip obvious social/media hosts that aren't paper landing pages
    if (SKIP_INSPECT_HOSTS.has(parsed.hostname.toLowerCase())) {
      return { finalUrl: clean, papers: [] };
    }

    const fetchImpl = this.http?.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      return { finalUrl: clean, papers: [] };
    }

    if (typeof this.http?._pace === "function") {
      await this.http._pace("web");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const resp = await fetchImpl(clean, {
        method: "GET",
        redirect: "follow",
        headers: {
          "User-Agent": this.http?.userAgent || "audit-your-prof/0.1.0",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        signal: controller.signal,
      });
      clearTimeout(timer);

      const finalUrl = resp.url || clean;
      try {
        assertSafePublicUrl(finalUrl);
      } catch {
        return { finalUrl: clean, papers: [] };
      }

      // First check the resolved final URL itself (handles t.co -> doi.org / publisher / pubmed / arxiv!)
      const fromFinalUrl = extractPaperIdentifiersFromString(finalUrl, {
        sourceUrl: finalUrl,
        foundIn,
      });
      if (fromFinalUrl.length > 0) {
        return { finalUrl, papers: fromFinalUrl };
      }

      // Check if a shortlink redirected to a ScienceDirect PII URL
      const piiFinal = await this.resolveScienceDirectPii(finalUrl, { foundIn });
      if (piiFinal.length > 0) {
        return { finalUrl, papers: piiFinal };
      }

      const contentType = String(resp.headers?.get?.("content-type") || "").toLowerCase();
      if (!resp.ok || (contentType && !contentType.includes("html") && !contentType.includes("xml") && !contentType.includes("json"))) {
        return { finalUrl, papers: [] };
      }

      const html = await resp.text().catch(() => "");
      const fromHtml = extractPaperIdentifiersFromHtml(html, finalUrl, foundIn);
      return { finalUrl, papers: fromHtml };
    } catch {
      clearTimeout(timer);
      return { finalUrl: clean, papers: [] };
    }
  }

  /**
   * Fetch a Twitter/X status URL and extract every referenced paper (DOI, arXiv, PMID, PMCID,
   * or publisher landing page) across both the main tweet and any quoted tweet.
   */
  async resolveTweetPapers(tweetUrlOrId, { inspectExternalUrls = true, maxExternalUrls = 8 } = {}) {
    const tweet = await this.fetchTweet(tweetUrlOrId);
    const papers = [];
    const seenKeys = new Set();
    const urlsToInspect = [];
    const seenInspectUrls = new Set();

    const addPapers = (refs) => {
      for (const r of refs || []) {
        const key = r.doi ? `doi:${r.doi}` : `${r.type}:${String(r.id).toLowerCase()}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          papers.push(r);
        }
      }
    };

    const scanBlock = (block, foundIn) => {
      if (!block) return;
      addPapers(extractPaperIdentifiersFromString(block.text || "", { sourceUrl: block.url || "", foundIn }));
      if (block.cardTitle) {
        addPapers(extractPaperIdentifiersFromString(block.cardTitle, { sourceUrl: block.url || "", foundIn }));
      }
      if (block.cardDescription) {
        addPapers(extractPaperIdentifiersFromString(block.cardDescription, { sourceUrl: block.url || "", foundIn }));
      }

      for (const u of block.urls || []) {
        const direct = extractPaperIdentifiersFromString(u, { sourceUrl: u, foundIn });
        if (direct.length > 0) {
          addPapers(direct);
        } else if (inspectExternalUrls && !seenInspectUrls.has(u)) {
          seenInspectUrls.add(u);
          urlsToInspect.push({ url: u, foundIn });
        }
      }
    };

    scanBlock(tweet, "tweet");
    if (tweet.quotedTweet) {
      scanBlock(tweet.quotedTweet, "quoted_tweet");
    }

    const unresolvedUrls = [];
    for (const item of urlsToInspect.slice(0, maxExternalUrls)) {
      const inspected = await this.inspectUrlForPapers(item.url, {
        foundIn: `${item.foundIn}_link`,
      });
      if (inspected.papers.length > 0) {
        addPapers(inspected.papers);
      } else {
        unresolvedUrls.push(inspected.finalUrl || item.url);
      }
    }

    const mediaUrls = [
      ...(tweet.mediaUrls || []),
      ...(tweet.quotedTweet?.mediaUrls || []),
    ];

    return {
      tweet,
      papers,
      unresolvedUrls: [...new Set(unresolvedUrls)],
      mediaUrls: [...new Set(mediaUrls)],
    };
  }
}
