import {
  extractDoiFromTextOrUrl,
  normalizeDoi,
  normalizeOrcid,
  shortOpenAlexId,
} from "./rate-limit.mjs";

const STOP_WORDS = new Set([
  "of", "the", "and", "for", "in", "at", "de", "la", "du", "des", "university",
  "college", "institute", "department", "dept", "school", "faculty", "center",
  "centre", "laboratory", "lab", "research", "national", "state", "public",
]);

export function normalizeName(raw) {
  return String(raw || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractNameTokens(raw) {
  return normalizeName(raw)
    .split(" ")
    .filter((t) => t.length >= 2);
}

export function extractAffiliationKeywords(raw) {
  const norm = normalizeName(raw);
  return norm
    .split(" ")
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

export function namesMatchLoosely(a, b) {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = na.split(" ").filter(Boolean);
  const tb = nb.split(" ").filter(Boolean);
  if (ta.length === 0 || tb.length === 0) return false;
  const lastA = ta[ta.length - 1];
  const lastB = tb[tb.length - 1];
  if (lastA !== lastB) return false;
  const firstA = ta[0];
  const firstB = tb[0];
  if (firstA === firstB) return true;
  // Initial match (e.g., "J. Smith" vs "Jane Smith")
  if (firstA.length === 1 && firstB.startsWith(firstA)) return true;
  if (firstB.length === 1 && firstA.startsWith(firstB)) return true;
  return false;
}

export function detectProfileFalseMerge(profile, expectedName = "", expectedAffiliations = []) {
  const warnings = [];
  if (!profile) return warnings;

  const altNames = profile.displayNameAlternatives || [];
  if (expectedName) {
    const expNorm = normalizeName(expectedName);
    const expLast = expNorm.split(" ").pop() || "";
    const divergentAlts = altNames.filter((alt) => {
      const aNorm = normalizeName(alt);
      const aLast = aNorm.split(" ").pop() || "";
      return aLast && expLast && aLast !== expLast;
    });
    if (divergentAlts.length >= 2) {
      warnings.push(
        `OpenAlex profile ${profile.id} lists unrelated alternate surnames (${divergentAlts.slice(0, 3).join(", ")}) — possible false merge.`,
      );
    }
    if (profile.displayName && !namesMatchLoosely(profile.displayName, expectedName)) {
      warnings.push(
        `OpenAlex display name "${profile.displayName}" differs from "${expectedName}" — verify this is not a conflated homonym profile.`,
      );
    }
  }

  const instNames = [
    ...(profile.affiliations || []).map((a) => a.name),
    ...(profile.lastKnownInstitutions || []).map((i) => i.name),
  ].filter(Boolean);
  const uniqueCountries = new Set(
    [
      ...(profile.affiliations || []).map((a) => a.country),
      ...(profile.lastKnownInstitutions || []).map((i) => i.country),
    ].filter(Boolean),
  );
  if (uniqueCountries.size >= 4 && profile.worksCount > 150) {
    warnings.push(
      `Profile ${profile.id} spans ${uniqueCountries.size} countries and ${profile.worksCount} works — high risk of common-name merging in OpenAlex.`,
    );
  }

  if (expectedAffiliations.length > 0 && instNames.length > 0) {
    const expKeys = new Set(expectedAffiliations.flatMap(extractAffiliationKeywords));
    const hasAnyMatch = instNames.some((inst) => {
      const k = extractAffiliationKeywords(inst);
      return k.some((tok) => expKeys.has(tok));
    });
    if (!hasAnyMatch) {
      warnings.push(
        `Profile ${profile.id} affiliations (${instNames.slice(0, 3).join("; ")}) do not match expected institution(s).`,
      );
    }
  }

  return warnings;
}

export function matchAffiliationStrings(candidateStrings, targetAffiliations, targetInstIds = []) {
  const cleanCand = (candidateStrings || []).filter(Boolean);
  const cleanTarget = (targetAffiliations || []).filter(Boolean);
  if (cleanCand.length === 0 || (cleanTarget.length === 0 && targetInstIds.length === 0)) {
    return { matched: false, detail: "" };
  }

  const targetKeys = new Set(cleanTarget.flatMap(extractAffiliationKeywords));
  for (const cand of cleanCand) {
    const candKeys = extractAffiliationKeywords(cand);
    const overlap = candKeys.filter((k) => targetKeys.has(k));
    if (overlap.length >= 2 || (overlap.length === 1 && overlap[0].length >= 5)) {
      return { matched: true, detail: `Matched affiliation keywords (${overlap.slice(0, 3).join(", ")}) in "${cand}"` };
    }
  }
  return { matched: false, detail: "" };
}

/**
 * Resolve a paper seed (DOI, URL, or title/DOI string) across OpenAlex + CrossRef,
 * then inspect each seed author's OpenAlex profile for false merges and split IDs.
 */
export async function resolvePaperSeed(input, { openalex, crossref, zenodo } = {}) {
  const raw = String(input || "").trim();
  const doi = extractDoiFromTextOrUrl(raw);
  if (!doi) {
    throw new Error(
      "Could not extract a DOI from the paper input. Paste a DOI (e.g. 10.1038/...) or a publisher/journal URL containing a DOI.",
    );
  }

  const [oaWork, crWork] = await Promise.all([
    openalex ? openalex.getWorkByDoi(doi).catch(() => null) : null,
    crossref ? crossref.getWorkByDoi(doi).catch(() => null) : null,
  ]);

  let zenodoRec = null;
  if (zenodo && /zenodo\./i.test(doi)) {
    zenodoRec = await zenodo.getRecord(doi).catch(() => null);
  }

  if (!oaWork && !crWork && !zenodoRec) {
    throw new Error(`No OpenAlex, CrossRef, or Zenodo record found for DOI ${doi}.`);
  }

  const baseWork = mergeWorkRecords(oaWork, crWork, zenodoRec);
  const rawAuthorIds = (baseWork.authorships || []).map((a) => a.authorId).filter(Boolean);
  const profiles = openalex && rawAuthorIds.length > 0
    ? await openalex.getAuthorsByIds(rawAuthorIds).catch(() => [])
    : [];
  const profileMap = new Map(profiles.map((p) => [p.id, p]));

  const candidateAuthors = [];
  for (const auth of baseWork.authorships || []) {
    const profile = auth.authorId ? profileMap.get(auth.authorId) : null;
    const affStrings = [
      ...(auth.rawAffiliations || []),
      ...(auth.institutions || []).map((i) => i.name),
    ].filter(Boolean);
    const warnings = detectProfileFalseMerge(profile, auth.rawAuthorName || auth.displayName, affStrings);

    // Search for split profiles when OpenAlex is available
    let splitCandidates = [];
    if (openalex && (auth.rawAuthorName || auth.displayName)) {
      const resolved = await openalex.resolveAuthors(auth.rawAuthorName || auth.displayName, { perPage: 6 }).catch(() => []);
      splitCandidates = resolved
        .filter((r) => r.id !== auth.authorId && namesMatchLoosely(r.displayName, auth.rawAuthorName || auth.displayName))
        .map((r) => {
          const rAffs = [
            ...(r.affiliations || []).map((a) => a.name),
            ...(r.lastKnownInstitutions || []).map((i) => i.name),
          ].filter(Boolean);
          const affCheck = matchAffiliationStrings(rAffs, affStrings);
          return {
            id: r.id,
            displayName: r.displayName,
            orcid: r.orcid,
            worksCount: r.worksCount,
            affiliations: rAffs.slice(0, 4),
            affiliationMatch: affCheck.matched,
            reason: affCheck.detail || "Name match only — verify affiliation before merging",
          };
        });
    }

    const verifiedOrcid = warnings.length === 0 ? auth.orcid || profile?.orcid || "" : "";

    candidateAuthors.push({
      id: auth.authorId || `author-${normalizeName(auth.rawAuthorName || auth.displayName).replace(/\s+/g, "-")}`,
      name: auth.rawAuthorName || auth.displayName,
      orcid: verifiedOrcid,
      unverifiedOrcid: warnings.length > 0 ? (auth.orcid || profile?.orcid || "") : "",
      openalexIds: auth.authorId && warnings.length === 0 ? [auth.authorId] : [],
      flaggedOpenalexIds: auth.authorId && warnings.length > 0 ? [auth.authorId] : [],
      institutionIds: (auth.institutions || []).map((i) => i.id).filter(Boolean),
      affiliations: [...new Set(affStrings)],
      worksCount: profile?.worksCount || 0,
      warnings,
      splitCandidates,
      confirmed: warnings.length === 0,
      role: "seed_author",
    });
  }

  return {
    mode: "paper",
    seedWork: baseWork,
    candidateAuthors,
  };
}

/**
 * Resolve an Author Name + University/Affiliation query (the primary student flow!)
 * into ranked Identity Confirmation Cards with sample papers and homonym warnings.
 */
export async function resolveAuthorSeed(
  { name, affiliation = "", orcid = "" },
  { openalex, ror, crossref } = {},
) {
  const cleanName = String(name || "").trim();
  const cleanAff = String(affiliation || "").trim();
  const cleanOrcid = normalizeOrcid(orcid);
  if (!cleanName && !cleanOrcid) {
    throw new Error("Enter a professor's name (plus university/affiliation) or an ORCID.");
  }

  const [rorMatches, oaInstMatches, oaAuthorMatches] = await Promise.all([
    ror && cleanAff ? ror.resolveInstitution(cleanAff, { limit: 4 }).catch(() => []) : [],
    openalex && cleanAff ? openalex.resolveInstitutions(cleanAff, { perPage: 5 }).catch(() => []) : [],
    openalex && cleanName ? openalex.resolveAuthors(cleanName, { perPage: 10 }).catch(() => []) : [],
  ]);

  const targetAffStrings = [
    cleanAff,
    ...rorMatches.flatMap((r) => [r.displayName, ...(r.aliases || []), r.city]),
    ...oaInstMatches.map((i) => i.displayName),
  ].filter(Boolean);
  const targetInstIds = oaInstMatches.map((i) => i.id).filter(Boolean);
  const targetRors = new Set([
    ...rorMatches.map((r) => r.ror),
    ...oaInstMatches.map((i) => i.ror),
  ].filter(Boolean));

  // Institutional sweep: catch authors at smaller/regional universities whose split OpenAlex ID wasn't top-10 in global search
  const strayAuthorIds = new Set();
  if (openalex && cleanName && targetInstIds.length > 0) {
    const instWorks = await openalex.getWorksByInstitution(targetInstIds[0], { searchAuthor: cleanName, perPage: 30 }).catch(() => []);
    for (const w of instWorks) {
      for (const a of w.authorships || []) {
        if (a.authorId && namesMatchLoosely(a.rawAuthorName || a.displayName, cleanName)) {
          strayAuthorIds.add(a.authorId);
        }
      }
    }
  }

  const existingIds = new Set(oaAuthorMatches.map((a) => a.id));
  const missingStray = [...strayAuthorIds].filter((id) => !existingIds.has(id));
  const strayProfiles = openalex && missingStray.length > 0
    ? await openalex.getAuthorsByIds(missingStray).catch(() => [])
    : [];

  const allProfiles = [...oaAuthorMatches, ...strayProfiles];
  const candidates = [];

  for (const p of allProfiles) {
    const pInstIds = [
      ...(p.affiliations || []).map((a) => a.id),
      ...(p.lastKnownInstitutions || []).map((i) => i.id),
    ].filter(Boolean);
    const pRors = [
      ...(p.affiliations || []).map((a) => a.ror),
      ...(p.lastKnownInstitutions || []).map((i) => i.ror),
    ].filter(Boolean);
    const pAffNames = [
      ...(p.affiliations || []).map((a) => a.name),
      ...(p.lastKnownInstitutions || []).map((i) => i.name),
    ].filter(Boolean);

    let score = 0;
    const reasons = [];

    if (cleanOrcid && p.orcid && p.orcid === cleanOrcid) {
      score += 100;
      reasons.push(`Exact ORCID match (${cleanOrcid})`);
    }
    if (pInstIds.some((id) => targetInstIds.includes(id)) || pRors.some((r) => targetRors.has(r))) {
      score += 50;
      reasons.push("Exact institution ID / ROR match");
    } else if (cleanAff) {
      const affRes = matchAffiliationStrings(pAffNames, targetAffStrings, targetInstIds);
      if (affRes.matched) {
        score += 35;
        reasons.push(affRes.detail);
      }
    }
    if (cleanName && normalizeName(p.displayName) === normalizeName(cleanName)) {
      score += 20;
      reasons.push("Exact name match");
    } else if (cleanName && namesMatchLoosely(p.displayName, cleanName)) {
      score += 10;
      reasons.push("Loose/initial name match");
    }
    if (strayAuthorIds.has(p.id)) {
      score += 15;
      reasons.push("Found via institutional-works sweep");
    }

    const warnings = detectProfileFalseMerge(p, cleanName, cleanAff ? targetAffStrings : []);

    // Fetch up to 4 sample works for the top candidates so students can visually verify it's the right professor
    candidates.push({
      id: p.id,
      name: p.displayName || cleanName,
      orcid: p.orcid || "",
      openalexIds: [p.id],
      institutionIds: [...new Set(pInstIds)],
      affiliations: [...new Set(pAffNames)].slice(0, 6),
      worksCount: p.worksCount,
      citedByCount: p.citedByCount,
      score,
      reasons,
      warnings,
      sampleWorks: [],
      confirmed: false,
      role: "seed_author",
    });
  }

  candidates.sort((a, b) => b.score - a.score || b.worksCount - a.worksCount);

  // Hydrate sample titles for top 5 candidates so the student can recognize their prof immediately
  if (openalex) {
    const top = candidates.slice(0, 5);
    await Promise.all(
      top.map(async (c) => {
        const works = await openalex.getWorksByAuthorIds([c.id], { perPage: 5, maxPages: 1 }).catch(() => []);
        c.sampleWorks = works.slice(0, 4).map((w) => ({
          doi: w.doi,
          title: w.title,
          year: w.year,
          venue: w.venue,
          isRetracted: w.isRetracted,
        }));
      }),
    );
  }

  // Fallback hint via CrossRef if OpenAlex returned zero profiles
  let crossrefFallback = [];
  if (candidates.length === 0 && crossref && cleanName) {
    const crWorks = await crossref.searchWorks({ author: cleanName, affiliation: cleanAff, rows: 10 }).catch(() => []);
    crossrefFallback = crWorks.slice(0, 5).map((w) => ({
      doi: w.doi,
      title: w.title,
      year: w.year,
      venue: w.venue,
    }));
  }

  return {
    mode: "author",
    query: { name: cleanName, affiliation: cleanAff, orcid: cleanOrcid },
    resolvedInstitutions: oaInstMatches.slice(0, 4),
    rorInstitutions: rorMatches.slice(0, 4),
    candidateAuthors: candidates.slice(0, 10),
    crossrefFallback,
  };
}

/**
 * Strictly verify whether a candidate work belongs to one of the confirmed authors.
 * Enforces the Zero-Homonym Standard: requires at least one positive identity signal
 * beyond a bare OpenAlex Author ID (which may be falsely merged).
 */
export function classifyCandidateWork(work, confirmedAuthors, { knownLocalCoauthors = new Set(), page1Text = "" } = {}) {
  const confirmedIds = new Set(confirmedAuthors.flatMap((a) => a.openalexIds || []).map(shortOpenAlexId));
  const confirmedOrcids = new Set(confirmedAuthors.map((a) => normalizeOrcid(a.orcid)).filter(Boolean));
  const confirmedInstIds = new Set(confirmedAuthors.flatMap((a) => a.institutionIds || []).map(shortOpenAlexId));
  const confirmedAffs = confirmedAuthors.flatMap((a) => a.affiliations || []).filter(Boolean);
  const confirmedNames = confirmedAuthors.map((a) => a.name).filter(Boolean);

  const matchedAuthors = [];
  const signals = [];
  let hasExplicitDifferentAffiliation = false;
  let mismatchedAffiliationText = "";

  for (const auth of work.authorships || []) {
    const authName = auth.rawAuthorName || auth.displayName || "";
    const matchedTarget = confirmedAuthors.find(
      (ca) =>
        (auth.authorId && (ca.openalexIds || []).includes(auth.authorId)) ||
        (auth.orcid && ca.orcid && normalizeOrcid(auth.orcid) === normalizeOrcid(ca.orcid)) ||
        namesMatchLoosely(authName, ca.name),
    );
    if (!matchedTarget) continue;

    matchedAuthors.push(matchedTarget.name);

    // Signal 1: Verified ORCID match
    if (auth.orcid && confirmedOrcids.has(normalizeOrcid(auth.orcid))) {
      signals.push(`verified_orcid:${auth.orcid}`);
    }

    // Signal 2: Institution ID or raw affiliation match
    const authInstIds = (auth.institutions || []).map((i) => shortOpenAlexId(i.id)).filter(Boolean);
    const authAffStrings = [
      ...(auth.rawAffiliations || []),
      ...(auth.institutions || []).map((i) => i.name),
    ].filter(Boolean);

    const instIdMatch = authInstIds.some((id) => confirmedInstIds.has(id));
    const affStrMatch = matchAffiliationStrings(authAffStrings, confirmedAffs, [...confirmedInstIds]);

    if (instIdMatch) {
      signals.push(`institution_id:${authInstIds.find((id) => confirmedInstIds.has(id))}`);
    } else if (affStrMatch.matched) {
      signals.push(`affiliation_match:${affStrMatch.detail}`);
    } else if (authAffStrings.length > 0 && confirmedAffs.length > 0) {
      hasExplicitDifferentAffiliation = true;
      mismatchedAffiliationText = authAffStrings.join("; ");
    }

    // Signal 3: Exact OpenAlex ID match (only counts as corroborating if profile wasn't flagged)
    if (auth.authorId && confirmedIds.has(auth.authorId)) {
      signals.push(`openalex_id:${auth.authorId}`);
    }
  }

  // Signal 4: Co-author overlap (>=2 confirmed authors OR overlap with confirmed local co-authors)
  const uniqueMatched = [...new Set(matchedAuthors)];
  if (uniqueMatched.length >= 2) {
    signals.push(`coauthor_seed_overlap:${uniqueMatched.join(" + ")}`);
  } else {
    for (const auth of work.authorships || []) {
      const normCo = normalizeName(auth.rawAuthorName || auth.displayName || "");
      if (normCo && knownLocalCoauthors.has(normCo) && !confirmedNames.some((n) => namesMatchLoosely(n, normCo))) {
        signals.push(`coauthor_ring_overlap:${auth.displayName || auth.rawAuthorName}`);
        break;
      }
    }
  }

  // Signal 5: Page-1 PDF verification text
  if (page1Text && confirmedAffs.length > 0) {
    const p1Match = matchAffiliationStrings([page1Text], confirmedAffs);
    if (p1Match.matched) {
      signals.push(`page1_pdf_match:${p1Match.detail}`);
    }
  }

  const strongSignals = signals.filter(
    (s) =>
      s.startsWith("verified_orcid:") ||
      s.startsWith("institution_id:") ||
      s.startsWith("affiliation_match:") ||
      s.startsWith("coauthor_") ||
      s.startsWith("page1_pdf_match:"),
  );

  if (uniqueMatched.length === 0) {
    return {
      bucket: "excluded_homonym",
      matchedAuthors: [],
      signals,
      reason: "None of the confirmed author names or IDs appear on this work.",
    };
  }

  if (strongSignals.length > 0) {
    return {
      bucket: "confirmed",
      matchedAuthors: uniqueMatched,
      signals,
      reason: strongSignals[0],
    };
  }

  if (hasExplicitDifferentAffiliation) {
    return {
      bucket: "excluded_homonym",
      matchedAuthors: uniqueMatched,
      signals,
      reason: `Affiliation mismatch ("${mismatchedAffiliationText}") with no verified ORCID or co-author overlap — excluded as homonym.`,
    };
  }

  return {
    bucket: "needs_verification",
    matchedAuthors: uniqueMatched,
    signals,
    reason: "Blank/missing affiliation metadata and no verified ORCID or co-author overlap — inspect PDF page 1 before admitting.",
  };
}

export function mergeWorkRecords(...records) {
  const valid = records.filter(Boolean);
  if (valid.length === 0) return null;
  const primary = { ...valid[0] };
  const sources = new Set(primary.sources || []);
  const aliasDois = new Set(primary.aliasDois || []);

  for (const rec of valid.slice(1)) {
    for (const s of rec.sources || []) sources.add(s);
    if (rec.doi && primary.doi && normalizeDoi(rec.doi) !== normalizeDoi(primary.doi)) {
      aliasDois.add(normalizeDoi(rec.doi));
    }
    if (rec.conceptDoi && normalizeDoi(rec.conceptDoi) !== normalizeDoi(primary.doi)) {
      aliasDois.add(normalizeDoi(rec.conceptDoi));
    }
    if (!primary.doi && rec.doi) primary.doi = normalizeDoi(rec.doi);
    if (!primary.openalexId && rec.openalexId) primary.openalexId = rec.openalexId;
    if ((!primary.title || primary.title.startsWith("(Untitled")) && rec.title) primary.title = rec.title;
    if (!primary.year && rec.year) primary.year = rec.year;
    if (!primary.venue && rec.venue) primary.venue = rec.venue;
    if (!primary.publisher && rec.publisher) primary.publisher = rec.publisher;
    if (!primary.oaPdfUrl && (rec.oaPdfUrl || rec.pdfUrl)) {
      primary.oaPdfUrl = rec.oaPdfUrl || rec.pdfUrl;
      primary.isOa = true;
    }
    if (!primary.landingPageUrl && rec.landingPageUrl) primary.landingPageUrl = rec.landingPageUrl;
    if (rec.isRetracted) {
      primary.isRetracted = true;
      primary.retractionNote = primary.retractionNote || rec.retractionNote || "Flagged as retracted";
    }
    if (rec.hasCorrection) {
      primary.hasCorrection = true;
      primary.retractionNote = primary.retractionNote || rec.retractionNote || "Correction/erratum recorded";
    }
    if ((!primary.authorships || primary.authorships.length === 0) && rec.authorships?.length) {
      primary.authorships = rec.authorships;
    }
  }

  primary.sources = [...sources];
  primary.aliasDois = [...aliasDois];
  return primary;
}
