# Audit Your Prof

Check a professor's or lab's published papers locally before you spend 5 years in a lab—or use it in a research-methods seminar to practice statistical verification.

![Audit Your Prof Side-by-Side PDF Verification](docs/images/02-inspect-findings.svg)

> **Guides & Sister Tools:**
> - [**Full Walkthrough Guide (Meridian Demo Lab)**](docs/walkthrough.md)
> - [**Website:** audityourprof.org](https://audityourprof.org)
> - [**Sister Tool:** Dissertation Workspace](https://pubbug.org/author-review) (migrated to [dnncha/pubbug](https://github.com/dnncha/pubbug) — private browser self-review & local app via `pubbug dissertation app --open`)

## What It Does

1. **Start from a Name + University, Paper Link, or Tweet URL:** Paste a paper DOI/URL, a Twitter/X tweet URL mentioning one or more papers, or enter a professor's name + institution (and optional ORCID).
2. **Zero-Homonym Identity Gate:** Resolves OpenAlex, CrossRef, ROR, and ORCID profiles, flags common-name conflations and split IDs, and lets you confirm the exact researcher before scanning.
3. **Spider the Lab Network (Tier 1 & Optional Tier 2):** Collects verified works by the researcher, checks retractions, corrections, and live [PubBug](https://pubbug.org) clearinghouse coverage, and optionally expands to frequent lab co-authors.
4. **Batch Local Scanning (OA + Europe PMC + University Library PDFs):** Downloads OA PDFs automatically (with Europe PMC fallback), lets you attach local library-downloaded PDFs to paywalled rows, renders PDF pages side-by-side with findings, and runs [PubBug](https://github.com/dnncha/pubbug) locally (`PUBBUG_OFFLINE_ONLY=1`).
5. **Preflight-Gated PubBug Submission:** When a paper is visually/arithmetically verified (`verified_discrepancy`), Audit Your Prof runs live `lookup_paper` dedup + `preflight_anti_fp` on `pubbug.org` and submits directly via `agent_contribute` (with a `pb_ag_...` agent key) or generates an official PubBug `handoff_review` Contribute link—automatically when **Auto-submit** is enabled or on-demand via button/CLI.

## Quick Install (Mac & Windows)

Requires **Node.js 22+** ([nodejs.org](https://nodejs.org)). Zero npm dependencies in this repository.

**macOS / Linux:**
```bash
curl -fsSL https://raw.githubusercontent.com/alectionary/audit-your-prof/main/install.sh | bash
```

**Windows 10 / 11 (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/alectionary/audit-your-prof/main/install.ps1 | iex
```

## Command Line

```bash
# Launch the local 5-tab web app (http://127.0.0.1:4322)
node bin/audit-your-prof.mjs app --open

# Or inspect the bundled fictional Demo Lab directly
node bin/audit-your-prof.mjs status --dir examples/meridian-lab-demo
node bin/audit-your-prof.mjs ui --dir examples/meridian-lab-demo --open
```

Step-by-step CLI workflow:

```bash
# 1. Start from a professor + university (or: seed <doi|url|tweet-url>, or: tweet <tweet-url> --inspect-only)
node bin/audit-your-prof.mjs lookup --name "Jane Smith" --affiliation "State University" --dir ./my-audit
# Or seed directly from a Twitter/X post mentioning one or more papers:
# node bin/audit-your-prof.mjs seed https://x.com/user/status/1234567890 --dir ./my-audit

# 2. Confirm exact OpenAlex author ID(s) & spider Tier-1 (+ optional --tier2 lab network)
node bin/audit-your-prof.mjs confirm A5000000001 --dir ./my-audit
node bin/audit-your-prof.mjs expand --tier2 --dir ./my-audit

# 3. Screen PubBug clearinghouse, fetch OA PDFs (with Europe PMC fallback), or attach paywalled PDF
node bin/audit-your-prof.mjs screen --dir ./my-audit
node bin/audit-your-prof.mjs fetch --limit 15 --dir ./my-audit
node bin/audit-your-prof.mjs attach-pdf 10.1234/paywalled ~/Downloads/paper.pdf --dir ./my-audit

# 4. Batch-scan all downloaded/attached PDFs locally with PubBug
node bin/audit-your-prof.mjs scan --all --dir ./my-audit

# 5. Submit verified discrepancies to PubBug (runs lookup_paper + preflight_anti_fp first!)
PUBBUG_API_KEY=pb_ag_... node bin/audit-your-prof.mjs submit-pubbug --all --dir ./my-audit

# 6. Export private Lab Due-Diligence Brief, Spider Report, CSVs, copy-paste Tweet Drafts (TWEETS.md), and deterministic 1600x900 Infographics
node bin/audit-your-prof.mjs export --format bundle --dir ./my-audit
# Print ready-to-paste tweets directly (credits pubbug.org & notes not yet counter-checked by other models):
node bin/audit-your-prof.mjs export --format tweets --dir ./my-audit
# Render deterministic 1600x900 HTML/PNG infographic cards (receipt, optional direct PDF screenshot excerpts via --spec, and network scorecard):
node bin/audit-your-prof.mjs export --format infographics --dir ./my-audit --spec ./infographics-spec.json
```

## Guardrails & Neutrality

- **Private searches:** Runs on `127.0.0.1`. No central server stores which professor or lab you inspected.
- **Zero false-positive spam:** Unverified detector hits are never submitted to PubBug. Every submission requires `verified_discrepancy` status and must pass live `preflight_anti_fp` (`BLOCK_LIKELY_FP` is hard-blocked).
- **No scores or grades:** Reports only verifiable paper-level diagnostics, official retraction/correction metadata, and excluded-homonym logs.

## License

MIT — Copyright (c) 2026 alectionary
