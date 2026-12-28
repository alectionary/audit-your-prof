/**
 * Plain-English student-friendly explainer and false-positive verification
 * checklist for deterministic PubBug findings.
 */

const DETECTOR_GUIDES = {
  statcheck: {
    plainTitle: "Test statistic and p-value mismatch",
    whatItMeans:
      "Recomputing the p-value from the printed test statistic (t, F, r, χ², or Z) and degrees of freedom gives a different number than the p-value printed in the paper.",
    checkBeforeConcluding: [
      "Check whether the paper states a one-tailed test (halving the two-tailed p-value).",
      "Check whether the authors applied a multiple-testing correction (Bonferroni/FDR/Holm) to the printed p-value.",
      "Inspect the original PDF page visually to rule out a PDF OCR misread (e.g., '0.001' read as '0.01' or minus sign dropped).",
    ],
  },
  grim: {
    plainTitle: "Impossible mean for an integer scale & sample size (GRIM)",
    whatItMeans:
      "When every participant's score is a whole number (like a 1–5 Likert item), only certain decimal endings are mathematically possible for a given sample size N.",
    checkBeforeConcluding: [
      "Verify that N in the table is the exact item-level sample size (no missing values or pairwise deletion).",
      "Confirm the variable is a single integer item rather than a multi-item composite or weighted average.",
      "Check whether the paper uses half-points or continuous measurements.",
    ],
  },
  ml_metrics: {
    plainTitle: "Impossible classification metric relationship",
    whatItMeans:
      "Accuracy, sensitivity (recall), specificity, precision, and F1 are mathematically coupled on any single dataset—for example, binary accuracy must lie between sensitivity and specificity, and F1 must equal the harmonic mean of precision and recall.",
    checkBeforeConcluding: [
      "Confirm the row is from a single test set rather than an average across k-fold cross-validation runs.",
      "Check if precision/recall/F1 are macro-averaged vs. weighted-averaged across multiple classes.",
      "Inspect the PDF table alignment to make sure columns didn't shift during text extraction.",
    ],
  },
  ml_confusion_matrix: {
    plainTitle: "Confusion-matrix counts contradict derived metrics",
    whatItMeans:
      "The printed TP/FP/TN/FN integer counts produce a different accuracy, precision, recall, specificity, F1, or MCC than the percentages reported alongside them.",
    checkBeforeConcluding: [
      "Confirm which class is labeled 'Positive' (swapping positive/negative flips sensitivity and specificity).",
      "Check whether the counts are from one fold while metrics are averaged over multiple folds.",
      "Verify the table headers on the original PDF page.",
    ],
  },
  numbers: {
    plainTitle: "Arithmetic or percentage inconsistency",
    whatItMeans:
      "Printed counts, subtotals, percentages, or ratios do not add up to the reported total (beyond normal rounding tolerance).",
    checkBeforeConcluding: [
      "Check whether categories are non-mutually-exclusive (e.g., 'select all that apply' can legitimately sum above 100%).",
      "Check footnotes for missing responses or excluded participants.",
      "Verify the exact table rows on the PDF page.",
    ],
  },
  clinical_tables: {
    plainTitle: "Table summary or statistical bound discrepancy",
    whatItMeans:
      "Values inside a structured results table (such as confidence intervals, odds ratios, p-values, or subgroup totals) conflict with each other mathematically.",
    checkBeforeConcluding: [
      "Check table footnotes for adjusted vs. unadjusted models (an adjusted OR won't match raw 2×2 counts).",
      "Confirm whether percentages use row denominators or column denominators.",
      "Visually inspect the table on the PDF to confirm no column wrap occurred.",
    ],
  },
  phrases: {
    plainTitle: "Unusual / tortured phrasing or drafting artifact",
    whatItMeans:
      "The text contains phrasing associated with automated paraphrasing ('tortured phrases') or unedited LLM drafting artifacts.",
    checkBeforeConcluding: [
      "Read the full surrounding paragraph on the PDF page to confirm context.",
      "Distinguish non-native English phrasing from genuine unedited drafting artifacts.",
    ],
  },
};

const DEFAULT_GUIDE = {
  plainTitle: "Automated numerical or structural check",
  whatItMeans:
    "A deterministic consistency check flagged a mismatch between related numbers or statements in the text.",
  checkBeforeConcluding: [
    "Open the original PDF page and visually verify the exact printed numbers.",
    "Check footnotes and Methods for sample-size exclusions, weighting, or alternative formulas.",
    "Run an independent calculation before recording this as a verified discrepancy.",
  ],
};

export function explainFindingForStudent(finding) {
  const det = String(finding?.detector || "").toLowerCase();
  let guide = DEFAULT_GUIDE;
  for (const [prefix, entry] of Object.entries(DETECTOR_GUIDES)) {
    if (det === prefix || det.startsWith(`${prefix}_`) || det.includes(prefix)) {
      guide = entry;
      break;
    }
  }
  return {
    ...finding,
    studentGuide: {
      plainTitle: guide.plainTitle,
      whatItMeans: guide.whatItMeans,
      checkBeforeConcluding: guide.checkBeforeConcluding,
    },
  };
}
