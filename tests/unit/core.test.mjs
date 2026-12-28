import assert from "node:assert/strict";
import test from "node:test";
import {
  assertSafePublicUrl,
  doiPrefix,
  extractDoiFromTextOrUrl,
  isValidDoi,
  normalizeDoi,
  normalizeOrcid,
} from "../../src/rate-limit.mjs";
import {
  classifyCandidateWork,
  detectProfileFalseMerge,
  namesMatchLoosely,
} from "../../src/identity.mjs";
import { explainFindingForStudent } from "../../src/explainer.mjs";
import { buildPubBugHandoffForPaper, redactOutboundText } from "../../src/pubbug-handoff.mjs";

test("DOI, ORCID, and SSRF URL guards behave strictly", () => {
  assert.equal(normalizeDoi("https://doi.org/10.62486/MO202551."), "10.62486/mo202551");
  assert.equal(isValidDoi("10.62486/mo202551"), true);
  assert.equal(doiPrefix("10.62486/mo202551"), "10.62486");
  assert.equal(
    extractDoiFromTextOrUrl("https://publisher.example/articles/10.56294/gr2025101/pdf"),
    "10.56294/gr2025101",
  );
  assert.equal(normalizeOrcid("https://orcid.org/0000-0002-7993-3393"), "0000-0002-7993-3393");
  assert.equal(normalizeOrcid("not-an-orcid"), "");

  assert.doesNotThrow(() => assertSafePublicUrl("https://api.openalex.org/works"));
  assert.throws(() => assertSafePublicUrl("http://127.0.0.1:4322/secret"), /private\/local/i);
  assert.throws(() => assertSafePublicUrl("http://169.254.169.254/latest"), /private\/local/i);
  assert.throws(() => assertSafePublicUrl("file:///etc/passwd"), /protocol/i);
});

test("detectProfileFalseMerge catches common-name OpenAlex conflation and institution mismatch", () => {
  const conflated = {
    id: "A5041993713",
    displayName: "S. Sudha Kumari",
    displayNameAlternatives: ["Sangeeta Kumari", "Sudha Rao", "S. Sharma"],
    worksCount: 240,
    affiliations: [
      { id: "I1", name: "Unrelated Institute A", country: "US" },
      { id: "I2", name: "Unrelated Institute B", country: "GB" },
      { id: "I3", name: "Unrelated Institute C", country: "DE" },
      { id: "I4", name: "Unrelated Institute D", country: "IN" },
    ],
    lastKnownInstitutions: [],
  };

  const warnings = detectProfileFalseMerge(conflated, "Sangeeta Kumari", ["Nalanda Open University"]);
  assert.ok(warnings.length >= 2, `Expected false-merge warnings, got: ${JSON.stringify(warnings)}`);
  assert.equal(namesMatchLoosely("J. Smith", "Jane Smith"), true);
  assert.equal(namesMatchLoosely("Jane Doe", "Jane Smith"), false);
});

test("classifyCandidateWork enforces Zero-Homonym Standard across confirmed, needs_verification, and excluded_homonym", () => {
  const confirmedAuthors = [
    {
      name: "Elena Vance",
      orcid: "0000-0002-0000-0001",
      openalexIds: ["A9001"],
      institutionIds: ["I9001"],
      affiliations: ["Meridian State University"],
    },
  ];

  // Confirmed via affiliation match
  const matched = classifyCandidateWork(
    {
      doi: "10.99999/ok.1",
      authorships: [
        { authorId: "A9001", rawAuthorName: "Elena Vance", orcid: "", institutions: [{ id: "I9001", name: "Meridian State University" }], rawAffiliations: ["Meridian State University"] },
      ],
    },
    confirmedAuthors,
  );
  assert.equal(matched.bucket, "confirmed");

  // Excluded homonym: explicit different affiliation, no ORCID or co-author overlap
  const homonym = classifyCandidateWork(
    {
      doi: "10.88888/wrong.1",
      authorships: [
        { authorId: "A9001", rawAuthorName: "Elena Vance", orcid: "", institutions: [{ id: "I9999", name: "Northcoast Polytechnic" }], rawAffiliations: ["Department of Marine Botany, Northcoast Polytechnic"] },
      ],
    },
    confirmedAuthors,
  );
  assert.equal(homonym.bucket, "excluded_homonym");
  assert.match(homonym.reason, /Affiliation mismatch/i);

  // Blank affiliation -> needs_verification (never silently admitted!)
  const blank = classifyCandidateWork(
    {
      doi: "10.5281/zenodo.99999",
      authorships: [
        { authorId: "A9001", rawAuthorName: "Elena Vance", orcid: "", institutions: [], rawAffiliations: [] },
      ],
    },
    confirmedAuthors,
  );
  assert.equal(blank.bucket, "needs_verification");
});

test("explainFindingForStudent attaches student-friendly false-positive checklist", () => {
  const out = explainFindingForStudent({
    id: "f1",
    detector: "ml_metrics",
    severity: "CRITICAL",
    label: "Accuracy outside [Sens, Spec]",
  });
  assert.match(out.studentGuide.plainTitle, /classification/i);
  assert.ok(out.studentGuide.checkBeforeConcluding.length >= 2);
});

test("buildPubBugHandoffForPaper enforces verification & preflight gates and redacts local paths/emails", () => {
  const blocked = buildPubBugHandoffForPaper({
    doi: "10.99999/demo.1",
    reviewStatus: "flagged_unverified",
    findings: [{ detector: "statcheck", label: "p mismatch" }],
  });
  assert.equal(blocked.ready, false);
  assert.ok(blocked.blockers.length >= 1);

  const blockedFp = buildPubBugHandoffForPaper({
    doi: "10.99999/demo.1",
    reviewStatus: "verified_discrepancy",
    preflight: { verdict: "BLOCK_LIKELY_FP" },
    findings: [{ detector: "statcheck", label: "p mismatch" }],
  });
  assert.equal(blockedFp.ready, false);

  const sampleLocalPath = ["", "Users", "student", "Desktop", "paper.pdf"].join("/");
  const ready = buildPubBugHandoffForPaper({
    doi: "10.99999/demo.1",
    title: "Demo Paper",
    reviewStatus: "verified_discrepancy",
    reviewNote: `Verified file ${sampleLocalPath} emailed to test@example.edu`,
    preflight: { verdict: "PASS" },
    findings: [{ detector: "statcheck", label: "p mismatch", reported: "p = .012", computed: "p = .268" }],
  });
  assert.equal(ready.ready, true);
  assert.ok(ready.contributeUrl.startsWith("https://pubbug.org/contribute#draft="));
  assert.equal(ready.payload.evidence.includes(sampleLocalPath), false);
  assert.doesNotMatch(ready.payload.evidence, /test@example\.edu/);
  assert.equal(redactOutboundText("contact a@b.org"), "contact <redacted-email>");
});
