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
   - Multi-paper Tweet preview/selection: `node bin/audit-your-prof.mjs tweet <TWEET_URL> --inspect-only` (and optional `--paper <1|2|DOI>` to seed a single paper from a multi-paper tweet). Elsevier/ScienceDirect PII links (`sciencedirect.com/.../pii/S...`) are resolved automatically via CrossRef `filter=alternative-id:<PII>` rather than HTML scraping or web-search guesses.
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
6. **Export Neutral Brief, Plain-English Tweet Drafts, & Optional Preflight-Gated Handoff:**
   - `node bin/audit-your-prof.mjs export --format bundle --dir <outDir>` (writes `SPIDER-REPORT.md`, `LAB-BRIEF.md`, `COHORT-SUMMARY.html`, `TWEETS.md`, and Tier-1/Tier-2 CSVs/DOI lists).
   - `node bin/audit-your-prof.mjs export --format tweets --dir <outDir>` outputs copy-and-pasteable **plain-English** drafts (avoiding dense stats jargon like `REML`, `df`, `OR on CI bound`, or `T1`/`T2` shorthand): a single post (`<=280` chars) and a **4-tweet thread** (`1/4`–`4/4`, each `<=280` chars) that leads with the clearest verified finding in the seed paper (`1/4`), summarizes the seed authors' other open-access papers (`2/4`), separately summarizes frequent co-authors' papers where the original authors were **not** involved (`3/4`), and ends with a **dedicated Tweet 4 (`4/4`)** crediting `pubbug.org` (as an open-source tool for spotting math & table errors in papers) and clearly stating that **these flags are first-pass AI checks — not yet double-checked by humans or other models, and not yet posted publicly**.
   - Only use `handoff <doi>` or `submit-pubbug` after visually confirming discrepancies on the original rendered PDF page and passing live `preflight_anti_fp` with 0 blockers.
7. **Optional Human-Gated Reply-Thread Posting to X (When Seeded from a Tweet):**
   - After presenting the plain-English 4-tweet thread for a tweet-seeded audit, offer to post it as a reply thread to the original tweet (or begin staging when the user confirms they are logged into X in the built-in browser).
   - **Stage & Pause Safety Gate:** Use the `browser` subagent (`Model: "flash"`) to open the original tweet URL in the logged-in X session, stage **Tweet 1 (`1/4`)** in the Reply modal, visually verify the logged-in handle and `pubbug.org` preview card on screenshot, and **pause before clicking Reply** until the user explicitly approves posting.
   - **Sequential Chaining (`1/4 → 2/4 → 3/4 → 4/4`):** Because X's Reply modal has no `+` ("Add another post") control for multi-tweet replies, once the user approves, reuse the same browser subagent via `send_message` to post Tweet 1, open Tweet 1's status URL and reply with Tweet 2, open Tweet 2's status URL and reply with Tweet 3, and open Tweet 3's status URL and reply with Tweet 4 — verifying the final screenshot and returning all 4 live status URLs.
