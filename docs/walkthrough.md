# Walkthrough: Vetting a Lab with Audit Your Prof

This 3-minute walkthrough uses the bundled fictional **Dr. Elena Vance · Meridian State University** Demo Lab (`examples/meridian-lab-demo/`) so you can try every step offline.

## 1. Launch the Local App

```bash
node bin/audit-your-prof.mjs app --open
```

Opens `http://127.0.0.1:4322` locally on your machine. Click **Open Demo Lab Walkthrough** on Tab 1 (*Start & My Labs*).

## 2. Confirm the Exact Person (Zero-Homonym Gate)

![Confirm Person](images/01-confirm-person.svg)

OpenAlex and other scholarly indexes routinely merge common names or split one professor across two IDs. Tab 2 shows each candidate profile's ORCID, institution, sample paper titles, and automatic homonym warnings (here, a marine botanist also named *Elena Vance* at *Northcoast Polytechnic* is flagged and excluded before any scan runs).

## 3. Spider Papers, Download OA PDFs, or Drop Library PDFs

In Tab 3 (*Papers & Lab Network*):
- Click **Check PubBug Clearinghouse** to screen all DOIs against live `pubbug.org` (`batch_lookup`).
- Click **Download OA PDFs (15)** to download open-access PDFs locally (with automatic **Europe PMC** fallback if a publisher returns HTTP 403).
- For paywalled journals where you have university-library access, click **Attach PDF** on any row to attach your local PDF.
- Click **Scan All Downloaded PDFs** to run local offline PubBug deterministic checks across every attached PDF in one click.
- Optionally click **Expand Lab Co-Authors (Tier 2)** to spider frequent collaborators from the same lab.

## 4. Inspect Findings Side-by-Side with the PDF & Submit to PubBug

![Inspect Findings](images/02-inspect-findings.svg)

In Tab 4 (*Inspect Findings*):
- Every PubBug flag is translated into plain English with a *"Check on the original PDF before concluding"* false-positive checklist.
- Use **Jump to p. N** to render the exact PDF page right beside the flag.
- Once visually and arithmetically verified, set status to **`verified_discrepancy`** and save.
- Click **Submit to PubBug** (or enable **Auto-submit verified findings to PubBug** in **PubBug Settings** with your `pb_ag_...` key) to automatically run live `lookup_paper` dedup + `preflight_anti_fp` + `agent_contribute` (or keyless `handoff_review` if no API key is configured).

## 5. Export Your Private Due-Diligence Brief

In Tab 5 (*Brief & PubBug*), export a private `LAB-BRIEF.md`, a full `SPIDER-REPORT.md`, and Tier-1/Tier-2 CSV/DOI queues, or batch-submit all verified discrepancies to PubBug.
