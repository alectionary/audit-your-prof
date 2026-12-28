---
name: audit-your-prof
description: >-
  Run a zero-homonym, local-first literature audit starting from a professor's
  name + university or a seed paper DOI/URL using Audit Your Prof and PubBug.
  Disambiguates OpenAlex/CrossRef/ORCID/ROR identities, expands Tier-1 author
  works and optional Tier-2 lab co-authors, screens DOIs against the live
  PubBug clearinghouse, runs local deterministic scans, and exports a neutral
  Due-Diligence Brief and Spider Report.
---

# Audit Your Prof Skill

## Workflow

1. **Seed from Professor + University or Paper DOI/URL:**
   - Professor mode: `node bin/audit-your-prof.mjs lookup --name "<Name>" --affiliation "<University>" --dir <outDir>`
   - Paper mode: `node bin/audit-your-prof.mjs seed <DOI_OR_URL> --dir <outDir>`
2. **Confirm Exact Researcher Identity (Zero-Homonym Gate):**
   - Inspect candidate OpenAlex profiles, ORCIDs, sample titles, and false-merge warnings.
   - Confirm only verified IDs: `node bin/audit-your-prof.mjs confirm <A...> --dir <outDir>`
3. **Spider Tier-1 (and Optional Tier-2 Lab Network):**
   - `node bin/audit-your-prof.mjs expand --dir <outDir>` (add `--tier2 --top-coauthors 5` to expand frequent lab collaborators).
   - Never admit unaffiliated works without checking PDF page 1; log confirmed non-matches as excluded homonyms.
4. **Screen Clearinghouse & Scan Locally:**
   - `node bin/audit-your-prof.mjs screen --dir <outDir>`
   - `node bin/audit-your-prof.mjs fetch --limit 15 --dir <outDir>`
   - `node bin/audit-your-prof.mjs scan <doi> --dir <outDir>`
5. **Export Neutral Brief & Optional Preflight-Gated Handoff:**
   - `node bin/audit-your-prof.mjs export --format bundle --dir <outDir>`
   - Only use `handoff <doi>` after visually confirming discrepancies on the original PDF and passing anti-FP preflight.
