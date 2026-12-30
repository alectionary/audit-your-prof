export const APP_NAME = "Audit Your Prof";
export const APP_SLUG = "audit-your-prof";
export const APP_VERSION = "0.1.0";
export const APP_URL = "https://audityourprof.org";
export const USER_AGENT = `audit-your-prof/${APP_VERSION} (${APP_URL}; local-first-literature-verification)`;

export const DEFAULT_PORT = 4322;
export const MANIFEST_FILENAME = "audit-your-prof.json";
export const STATE_DIRNAME = ".audit-your-prof";

export const VALID_REVIEW_STATUSES = [
  "unaudited",
  "clean",
  "flagged_unverified",
  "verified_discrepancy",
  "needs_verification",
  "false_positive",
  "published",
];

export const VALID_TIERS = ["seed", "tier1", "tier2", "needs_verification", "excluded_homonym"];

export const VALID_SEED_MODES = ["paper", "author", "tweet"];

export const RATE_LIMITS_RPS = {
  openalex: 5.0,
  crossref: 1.0,
  orcid: 4.0,
  zenodo: 0.5,
  ror: 4.0,
  pubbug: 2.0,
  pdf: 2.0,
  twitter: 1.5,
  web: 2.0,
};

export const DEFAULT_LIMITS = {
  tier1MaxWorks: 100,
  tier2TopCoauthors: 5,
  tier2MaxWorksPerCoauthor: 40,
  defaultPdfFetchLimit: 15,
};
