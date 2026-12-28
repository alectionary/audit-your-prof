# Audit Your Prof

Check a professor's or lab's published papers locally before you spend 5 years in a lab—or use it in a research-methods seminar to practice statistical verification.

> **Sister project to [Thesis Workbench](https://thesisworkbench.org):** Check your own dissertation with Thesis Workbench; check the published literature you're joining or building on with **Audit Your Prof** ([audityourprof.org](https://audityourprof.org)).

## What It Does

1. **Start from a Name + University or a Paper Link:** Paste a paper DOI/URL or enter a professor's name + institution (and optional ORCID).
2. **Zero-Homonym Identity Gate:** Resolves OpenAlex, CrossRef, ROR, and ORCID profiles, flags common-name conflations and split IDs, and lets you confirm the exact researcher before scanning.
3. **Spider the Lab Network (Tier 1 & Optional Tier 2):** Collects verified works by the researcher, checks retractions, corrections, and live [PubBug](https://pubbug.org) clearinghouse coverage, and optionally expands to frequent lab co-authors.
4. **Local Deterministic Verification:** Downloads open-access PDFs locally and runs [PubBug](https://github.com/dnncha/pubbug) checks (`statcheck`, GRIM, ML/table bounds, arithmetic consistency) with `PUBBUG_OFFLINE_ONLY=1`.
5. **Plain-English Explainers & Private Briefs:** Translates every flag into plain English with a *"Check on the PDF before concluding"* false-positive checklist, exports a private **Lab Due-Diligence Brief** or full **Spider Report**, and offers optional preflight-gated 1-click PubBug handoff for verified DOI errors.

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
# 1. Start from a professor + university (or: seed <doi-or-url>)
node bin/audit-your-prof.mjs lookup --name "Jane Smith" --affiliation "State University" --dir ./my-audit

# 2. Confirm the exact OpenAlex author ID(s) shown above
node bin/audit-your-prof.mjs confirm A5000000001 --dir ./my-audit

# 3. Spider Tier-1 papers (add --tier2 to expand frequent lab co-authors)
node bin/audit-your-prof.mjs expand --dir ./my-audit

# 4. Screen against live pubbug.org clearinghouse & download OA PDFs
node bin/audit-your-prof.mjs screen --dir ./my-audit
node bin/audit-your-prof.mjs fetch --limit 15 --dir ./my-audit

# 5. Run local PubBug scan & export a private Due-Diligence Brief
node bin/audit-your-prof.mjs scan 10.1234/example --dir ./my-audit
node bin/audit-your-prof.mjs export --format brief --dir ./my-audit --out LAB-BRIEF.md
```

## Guardrails & Neutrality

- **Private by architecture:** Runs on `127.0.0.1`. No central server stores which professor or lab you inspected.
- **No scores or grades:** Reports only verifiable paper-level diagnostics, official retraction/correction metadata, and excluded-homonym logs.
- **Automated flags are not verdicts:** Always inspect the original PDF page before treating a flag as a verified discrepancy. Absence of flags is not a clean bill of health.

## License

MIT — Copyright (c) 2026 alectionary
