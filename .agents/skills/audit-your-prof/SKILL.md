---
name: audit-your-prof
description: >-
  Run a zero-homonym, local-first literature audit starting from a professor's
  name + university, a seed paper DOI/URL, or a Twitter/X tweet URL using Audit
  Your Prof and PubBug. Disambiguates OpenAlex/CrossRef/ORCID/ROR identities,
  expands Tier-1 author works and optional Tier-2 lab co-authors, screens DOIs
  against the live PubBug clearinghouse, runs local deterministic scans, and
  exports a neutral Due-Diligence Brief, Spider Report, and compact HTML summary
  table.
---

# Audit Your Prof Skill

## Workflow

1. **Seed from Professor + University, Paper DOI/URL, or Twitter/X Tweet URL:**
   - Professor mode: `node bin/audit-your-prof.mjs lookup --name "<Name>" --affiliation "<University>" --dir <outDir>`
   - Paper or Tweet mode: `node bin/audit-your-prof.mjs seed <DOI_OR_URL_OR_TWEET_URL> --dir <outDir>`
   - Multi-paper Tweet preview/selection: `node bin/audit-your-prof.mjs tweet <TWEET_URL> --inspect-only` (and optional `--paper <1|2|DOI>` to seed a single paper from a multi-paper tweet).
2. **Confirm Exact Researcher Identity (Zero-Homonym Gate):**
   - Inspect candidate OpenAlex profiles, ORCIDs, sample titles, and false-merge warnings.
   - Confirm only verified IDs: `node bin/audit-your-prof.mjs confirm <A...> --dir <outDir>`
3. **Spider Tier-1 (and Optional Tier-2 Lab Network):**
   - `node bin/audit-your-prof.mjs expand --dir <outDir>` (add `--tier2 --top-coauthors 5` to expand frequent lab collaborators).
   - Never admit unaffiliated works without checking PDF page 1; log confirmed non-matches as excluded homonyms.
4. **Screen Clearinghouse, Retrieve OA PDFs (incl. OpenAlex Content API), & Scan Locally:**
   - `node bin/audit-your-prof.mjs screen --dir <outDir>`
   - `node bin/audit-your-prof.mjs fetch --limit 15 --dir <outDir>`
     - When `OPENALEX_API_KEY` (free tier: `$1/day` at `$0.01/PDF`) is set in the environment or local settings (`~/.audit-your-prof/settings.json`), `fetch` automatically falls back from primary OA links → Europe PMC → OpenAlex Content API (`content.openalex.org/works/<W...>.pdf`) to recover publisher-gated OA PDFs without bypassing paywalls or bot gates. Never print or commit API keys.
   - `node bin/audit-your-prof.mjs scan --all --dir <outDir>` (or `scan <doi>`)
5. **Present Summary & Cross-Cohort Comparisons Clearly:**
   - **Always split Tier 1 vs. Tier 2:** Separate works where the target researcher(s) ARE actual authors (`Seed + Tier 1`) from co-author ring works where they are NOT authors (`Tier 2`) so collaborator findings are never conflated with the target professor's own error rate.
   - **Always include the DOI Coverage Waterfall:** When the audited count is smaller than total discovered DOIs, show the exact accounting (books/chapters, non-article metadata stubs like PsycTESTS/PsycEXTRA, closed paywalled articles, OA-marked blocked/unreachable, OA pending, downloaded unscanned, and audited + `% of actual articles`).
   - **Prefer compact HTML `<table>` views for screenshots:** Wide Markdown tables collapse into stacked cards in chat UIs. Export `COHORT-SUMMARY.html` (`export --format html` or `export --format bundle`), or render a compact single-viewport inline HTML `<table>` when presenting multi-column cohort or waterfall summaries in chat.
6. **Export Neutral Brief, Copy-and-Paste Tweet Drafts, & Optional Preflight-Gated Handoff:**
   - `node bin/audit-your-prof.mjs export --format bundle --dir <outDir>` (writes `SPIDER-REPORT.md`, `LAB-BRIEF.md`, `COHORT-SUMMARY.html`, `TWEETS.md`, and Tier-1/Tier-2 CSVs/DOI lists).
   - `node bin/audit-your-prof.mjs export --format tweets --dir <outDir>` outputs copy-and-pasteable single-tweet and thread drafts (`<=280` chars each) that lead with any CRITICAL/HIGH/MEDIUM finding in the seed paper itself, summarize CRITICAL/HIGH/MEDIUM issues in the broader spider web (Tier 1 vs. Tier 2 cleanly split), credit `pubbug.org`, and explicitly note that findings have **not yet been counter-checked by other models**.
   - Only use `handoff <doi>` or `submit-pubbug` after visually confirming discrepancies on the original rendered PDF page and passing live `preflight_anti_fp` with 0 blockers.
