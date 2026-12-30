import { DEFAULT_LIMITS } from "./constants.mjs";
import {
  classifyCandidateWork,
  mergeWorkRecords,
  namesMatchLoosely,
  normalizeName,
} from "./identity.mjs";
import { doiPrefix, normalizeDoi, shortOpenAlexId } from "./rate-limit.mjs";

export function deduplicateWorks(works) {
  const byKey = new Map();
  const byTitleYear = new Map();

  for (const w of works || []) {
    if (!w) continue;
    const doi = normalizeDoi(w.doi || "");
    const oaId = shortOpenAlexId(w.openalexId || "");
    const key = doi ? `doi:${doi}` : oaId ? `oa:${oaId}` : `ty:${normalizeName(w.title)}:${w.year || ""}`;

    if (byKey.has(key)) {
      byKey.set(key, mergeWorkRecords(byKey.get(key), w));
      continue;
    }

    // Catch dual-registered alias DOIs (identical normalized title + same year)
    const tyKey = w.title && w.year ? `${normalizeName(w.title)}::${w.year}` : "";
    if (tyKey && byTitleYear.has(tyKey)) {
      const existingKey = byTitleYear.get(tyKey);
      const merged = mergeWorkRecords(byKey.get(existingKey), w);
      byKey.set(existingKey, merged);
      continue;
    }

    byKey.set(key, { ...w, doi, doiPrefix: doiPrefix(doi), openalexId: oaId });
    if (tyKey) byTitleYear.set(tyKey, key);
  }

  return [...byKey.values()].sort((a, b) => (b.year || 0) - (a.year || 0) || (b.citedByCount || 0) - (a.citedByCount || 0));
}

export function rankRecurringCoauthors(tier1Works, confirmedSeedAuthors, { minSharedPapers = 2 } = {}) {
  const seedIds = new Set(confirmedSeedAuthors.flatMap((a) => a.openalexIds || []).map(shortOpenAlexId));
  const seedNames = confirmedSeedAuthors.map((a) => a.name).filter(Boolean);
  const seedInstIds = new Set(confirmedSeedAuthors.flatMap((a) => a.institutionIds || []).map(shortOpenAlexId));

  const coauthors = new Map();
  for (const work of tier1Works || []) {
    for (const auth of work.authorships || []) {
      const name = auth.displayName || auth.rawAuthorName || "";
      if (!name) continue;
      if (auth.authorId && seedIds.has(auth.authorId)) continue;
      if (seedNames.some((sn) => namesMatchLoosely(sn, name))) continue;

      const key = auth.authorId || `name:${normalizeName(name)}`;
      if (!coauthors.has(key)) {
        coauthors.set(key, {
          id: auth.authorId || key,
          openalexId: auth.authorId || "",
          name,
          orcid: auth.orcid || "",
          sharedWorksCount: 0,
          sharedDois: [],
          affiliations: new Set(),
          institutionIds: new Set(),
          sameInstitutionAsSeed: false,
          publisherPrefixes: new Set(),
        });
      }
      const entry = coauthors.get(key);
      entry.sharedWorksCount += 1;
      if (work.doi) {
        entry.sharedDois.push(work.doi);
        const pref = doiPrefix(work.doi);
        if (pref) entry.publisherPrefixes.add(pref);
      }
      for (const aff of auth.rawAffiliations || []) entry.affiliations.add(aff);
      for (const inst of auth.institutions || []) {
        if (inst.name) entry.affiliations.add(inst.name);
        if (inst.id) {
          entry.institutionIds.add(inst.id);
          if (seedInstIds.has(inst.id)) entry.sameInstitutionAsSeed = true;
        }
      }
    }
  }

  return [...coauthors.values()]
    .filter((c) => c.sharedWorksCount >= minSharedPapers)
    .map((c) => ({
      ...c,
      affiliations: [...c.affiliations].slice(0, 6),
      institutionIds: [...c.institutionIds],
      publisherPrefixes: [...c.publisherPrefixes],
    }))
    .sort(
      (a, b) =>
        b.sharedWorksCount - a.sharedWorksCount ||
        Number(b.sameInstitutionAsSeed) - Number(a.sameInstitutionAsSeed) ||
        a.name.localeCompare(b.name),
    );
}

/**
 * Spider Tier-1 works for confirmed seed authors across OpenAlex + ORCID + CrossRef.
 */
export async function spiderTier1Corpus(
  confirmedAuthors,
  { openalex, orcid, crossref, seedDoi = "", seedDois = [], maxWorks = DEFAULT_LIMITS.tier1MaxWorks } = {},
) {
  const oaIds = [...new Set(confirmedAuthors.flatMap((a) => a.openalexIds || []).map(shortOpenAlexId).filter(Boolean))];
  const orcids = [...new Set(confirmedAuthors.map((a) => a.orcid).filter(Boolean))];
  const instIds = [...new Set(confirmedAuthors.flatMap((a) => a.institutionIds || []).map(shortOpenAlexId).filter(Boolean))];

  const fetched = [];
  if (openalex && oaIds.length > 0) {
    const oaWorks = await openalex.getWorksByAuthorIds(oaIds, { perPage: Math.min(100, maxWorks), maxPages: 2 }).catch(() => []);
    fetched.push(...oaWorks);
  }

  if (openalex && instIds.length > 0) {
    for (const auth of confirmedAuthors.slice(0, 4)) {
      if ((auth.flaggedOpenalexIds || []).length > 0 || (auth.openalexIds || []).length === 0) {
        const instWorks = await openalex
          .getWorksByInstitution(instIds[0], { searchAuthor: auth.name, perPage: 40 })
          .catch(() => []);
        fetched.push(...instWorks);
      }
    }
  }

  if (orcid && orcids.length > 0) {
    for (const oid of orcids) {
      const ow = await orcid.getWorks(oid).catch(() => []);
      fetched.push(...ow);
    }
  }

  if (crossref && oaIds.length === 0) {
    for (const auth of confirmedAuthors.slice(0, 3)) {
      const cw = await crossref
        .searchWorks({ author: auth.name, affiliation: auth.affiliations?.[0] || "", rows: 25 })
        .catch(() => []);
      fetched.push(...cw);
    }
  }

  const deduped = deduplicateWorks(fetched).slice(0, maxWorks);
  const seedDoiSet = new Set(
    [seedDoi, ...(Array.isArray(seedDois) ? seedDois : [])]
      .map(normalizeDoi)
      .filter(Boolean),
  );

  const tier1 = [];
  const needsVerification = [];
  const excludedHomonyms = [];

  for (const work of deduped) {
    const normWorkDoi = normalizeDoi(work.doi);
    if (normWorkDoi && seedDoiSet.has(normWorkDoi)) {
      continue;
    }
    const verdict = classifyCandidateWork(work, confirmedAuthors);
    if (verdict.bucket === "confirmed") {
      tier1.push({
        ...work,
        tier: "tier1",
        matchedAuthors: verdict.matchedAuthors,
        identitySignals: verdict.signals,
        disambiguationReason: verdict.reason,
      });
    } else if (verdict.bucket === "needs_verification") {
      needsVerification.push({
        ...work,
        tier: "needs_verification",
        matchedAuthors: verdict.matchedAuthors,
        identitySignals: verdict.signals,
        disambiguationReason: verdict.reason,
      });
    } else {
      excludedHomonyms.push({
        doi: work.doi,
        openalexId: work.openalexId,
        title: work.title,
        year: work.year,
        authorName: verdict.matchedAuthors.join(", ") || confirmedAuthors.map((a) => a.name).join(", "),
        reason: verdict.reason,
      });
    }
  }

  const recurringCoauthors = rankRecurringCoauthors(tier1, confirmedAuthors, { minSharedPapers: 2 });
  return { tier1, needsVerification, excludedHomonyms, recurringCoauthors };
}

/**
 * Expand Tier-2 ("Lab & Collaborator Network") from top recurring co-authors,
 * enforcing the same strict affiliation/homonym guardrails.
 */
export async function spiderTier2LabNetwork(
  selectedCoauthors,
  {
    openalex,
    existingDois = new Set(),
    topK = DEFAULT_LIMITS.tier2TopCoauthors,
    maxWorksPerCoauthor = DEFAULT_LIMITS.tier2MaxWorksPerCoauthor,
  } = {},
) {
  const chosen = (selectedCoauthors || []).slice(0, topK);
  const tier2 = [];
  const needsVerification = [];
  const excludedHomonyms = [];

  if (!openalex || chosen.length === 0) {
    return { tier2, needsVerification, excludedHomonyms };
  }

  const knownDois = new Set([...existingDois].map(normalizeDoi).filter(Boolean));
  const rawFetched = [];

  for (const co of chosen) {
    if (!co.openalexId) continue;
    const works = await openalex
      .getWorksByAuthorIds([co.openalexId], { perPage: Math.min(100, maxWorksPerCoauthor), maxPages: 1 })
      .catch(() => []);
    for (const w of works) {
      rawFetched.push({ work: w, coauthor: co });
    }
  }

  const seenInTier2 = new Set();
  for (const { work, coauthor } of rawFetched) {
    const d = normalizeDoi(work.doi || "");
    const dedupKey = d || work.openalexId || `${normalizeName(work.title)}:${work.year || ""}`;
    if ((d && knownDois.has(d)) || seenInTier2.has(dedupKey)) continue;

    const targetAuthorObj = {
      name: coauthor.name,
      orcid: coauthor.orcid || "",
      openalexIds: [coauthor.openalexId],
      institutionIds: coauthor.institutionIds || [],
      affiliations: coauthor.affiliations || [],
    };
    const verdict = classifyCandidateWork(work, [targetAuthorObj]);
    seenInTier2.add(dedupKey);

    if (verdict.bucket === "confirmed") {
      tier2.push({
        ...work,
        tier: "tier2",
        matchedAuthors: [coauthor.name],
        identitySignals: verdict.signals,
        disambiguationReason: verdict.reason,
      });
    } else if (verdict.bucket === "needs_verification") {
      needsVerification.push({
        ...work,
        tier: "needs_verification",
        matchedAuthors: [coauthor.name],
        identitySignals: verdict.signals,
        disambiguationReason: `[Lab co-author ${coauthor.name}] ${verdict.reason}`,
      });
    } else {
      excludedHomonyms.push({
        doi: work.doi,
        openalexId: work.openalexId,
        title: work.title,
        year: work.year,
        authorName: coauthor.name,
        reason: `[Lab co-author ${coauthor.name}] ${verdict.reason}`,
      });
    }
  }

  return {
    tier2: deduplicateWorks(tier2),
    needsVerification: deduplicateWorks(needsVerification),
    excludedHomonyms,
  };
}

export function clusterByPublisherPrefix(works) {
  const groups = new Map();
  for (const w of works || []) {
    const prefix = doiPrefix(w.doi || "") || "(no-doi)";
    if (!groups.has(prefix)) {
      groups.set(prefix, { prefix, publisher: w.publisher || "", count: 0, oaCount: 0, retractedCount: 0, dois: [] });
    }
    const g = groups.get(prefix);
    g.count += 1;
    if (w.isOa || w.oaPdfUrl) g.oaCount += 1;
    if (w.isRetracted) g.retractedCount += 1;
    if (w.doi) g.dois.push(w.doi);
    if (!g.publisher && w.publisher) g.publisher = w.publisher;
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix));
}
