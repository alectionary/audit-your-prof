# Agent Instructions (`audit-your-prof`)

1. **Bounded context:** `audit-your-prof` (`https://audityourprof.org`) owns the local-first student & researcher literature-spider workspace: paper or author+affiliation resolution, zero-homonym identity disambiguation, Tier-1/Tier-2 lab co-author expansion, read-only clearinghouse screening (`pubbug.org`), local OA PDF retrieval, plain-English finding explainers, cohort analytics, and the local `127.0.0.1` UI. Do **not** duplicate PubBug's statistical/forensic detectors here; delegate deterministic checks and anti-FP preflight to local PubBug via `src/pubbug-adapter.mjs`.
2. **Zero-homonym & evidence-only standard:** Never blindly trust an OpenAlex Author ID. Common names frequently suffer from false merges (conflated profiles/ORCIDs) or split IDs. Every admitted work must carry at least one verified positive identity signal (verified non-conflated ORCID, affiliation match, co-author overlap, or page-1 PDF confirmation). Never output personal scores, grades, or misconduct allegations—report only verifiable mathematical/statistical discrepancies and explicit homonym exclusion logs.
3. **Local privacy boundary:** Local PubBug scans always run with `PUBBUG_OFFLINE_ONLY=1`. Never auto-publish findings to `pubbug.org`; external handoff requires human verification, anti-FP preflight, and explicit 1-click user action via `src/pubbug-handoff.mjs`.
4. **Verification before committing:**
   - Run `npm run check`, `npm run test:unit`, `npm run test:contracts`, `npm run test:adapters`, `npm run test:e2e`, and `npm run hygiene`.
   - When a local PubBug checkout is available, also run `PUBBUG_REQUIRE_LIVE=1 npm test`.
5. **Commit identity:** Commit as `alectionary` with a `*@users.noreply.github.com` address and enable `.githooks` (`git config core.hooksPath .githooks`).
6. **Agent skill:** The bundled spider workflow skill lives at [`.agents/skills/audit-your-prof/SKILL.md`](.agents/skills/audit-your-prof/SKILL.md).
