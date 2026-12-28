import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SETTINGS_DIR = join(homedir(), ".audit-your-prof");
const SETTINGS_FILE = join(SETTINGS_DIR, "settings.json");

export const HARNESS_SPECS = [
  {
    id: "antigravity",
    name: "Google Antigravity (Gemini)",
    binaries: ["agy"],
    buildInvocation(binPath, prompt) {
      return { cmd: binPath, args: ["-p", prompt, "--disable-slash-commands", "--effort", "medium"], stdin: null };
    },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    binaries: ["gemini"],
    buildInvocation(binPath, prompt) {
      return { cmd: binPath, args: ["-p", prompt], stdin: null };
    },
  },
  {
    id: "claude",
    name: "Claude Code",
    binaries: ["claude"],
    buildInvocation(binPath, prompt) {
      return { cmd: binPath, args: ["-p"], stdin: prompt };
    },
  },
  {
    id: "codex",
    name: "Codex",
    binaries: ["codex"],
    buildInvocation(binPath, prompt) {
      return { cmd: binPath, args: ["exec", "-"], stdin: prompt };
    },
  },
  {
    id: "grokbuild",
    name: "GrokBuild",
    binaries: ["grokbuild", "grok"],
    buildInvocation(binPath, prompt) {
      return { cmd: binPath, args: ["-p", prompt], stdin: null };
    },
  },
  {
    id: "opencode",
    name: "OpenCode",
    binaries: ["opencode"],
    buildInvocation(binPath, prompt) {
      return { cmd: binPath, args: ["run", prompt], stdin: null };
    },
  },
];

function findBinaryOnPath(name, searchPath = process.env.PATH || "") {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of String(searchPath).split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = join(dir, `${name}${ext}`);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

export async function loadSettings(settingsPath = SETTINGS_FILE) {
  try {
    return JSON.parse(await readFile(settingsPath, "utf8"));
  } catch {
    return {};
  }
}

export async function saveSettings(patch, settingsPath = SETTINGS_FILE) {
  await mkdir(resolve(settingsPath, ".."), { recursive: true });
  const prev = await loadSettings(settingsPath);
  const next = { ...prev, ...patch };
  await writeFile(settingsPath, JSON.stringify(next, null, 2) + "\n", "utf8");
  try {
    await chmod(settingsPath, 0o600);
  } catch {
    // non-POSIX filesystem
  }
  return next;
}

export function detectAiBackends({ searchPath = process.env.PATH || "" } = {}) {
  return HARNESS_SPECS.map((spec) => {
    let resolved = null;
    for (const bin of spec.binaries) {
      resolved = findBinaryOnPath(bin, searchPath);
      if (resolved) break;
    }
    return {
      id: spec.id,
      name: spec.name,
      available: Boolean(resolved),
      binaryPath: resolved,
    };
  });
}

export function buildPaperVerificationPrompt(paper) {
  const flagList = (paper.findings || [])
    .slice(0, 12)
    .map(
      (f, i) =>
        `${i + 1}. [${f.detector}/${f.severity}] ${f.label} | reported: ${f.reported || "—"} | computed: ${f.computed || "—"} | excerpt: ${f.excerpt || "—"}`,
    )
    .join("\n");

  return [
    `Verify the automated statistical/arithmetic flags for this paper by visually checking the local PDF (${paper.localPdfPath || "no local PDF"}):`,
    `Title: ${paper.title}`,
    `DOI: ${paper.doi || "none"}`,
    `Year: ${paper.year || "unknown"}`,
    "",
    "Automated flags to verify (check for false positives such as 1-tailed tests, multiple-testing corrections, macro vs weighted averages, or PDF OCR column shifts):",
    flagList || "(No automated flags yet — perform a quick check of the main quantitative tables and statistics.)",
    "",
    "Return ONLY a JSON object inside ```json ... ``` with:",
    `{`,
    `  "doi": "${paper.doi || ""}",`,
    `  "reviewStatus": "clean | verified_discrepancy | false_positive | needs_verification",`,
    `  "isQuantitative": true,`,
    `  "pageCount": 10,`,
    `  "reviewNote": "Concise neutral factual summary of what you verified on the PDF.",`,
    `  "verifiedFindings": [`,
    `    { "id": "flag-1", "verified": true, "page": 4, "note": "Confirmed exact values on Table 2" }`,
    `  ]`,
    `}`,
  ].join("\n");
}

export function extractVerificationBundle(text) {
  const raw = String(text || "");
  const fenced = raw.match(/```json\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Could not locate a JSON verification bundle in AI output.");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

export function applyVerificationBundle(paper, bundle) {
  if (!bundle || typeof bundle !== "object") return paper;
  const validStatuses = new Set(["clean", "verified_discrepancy", "false_positive", "needs_verification", "flagged_unverified"]);
  if (validStatuses.has(bundle.reviewStatus)) {
    paper.reviewStatus = bundle.reviewStatus;
  }
  if (typeof bundle.isQuantitative === "boolean") {
    paper.isQuantitative = bundle.isQuantitative;
  }
  if (Number.isInteger(bundle.pageCount) && bundle.pageCount > 0) {
    paper.pageCount = bundle.pageCount;
  }
  if (typeof bundle.reviewNote === "string" && bundle.reviewNote.trim()) {
    paper.reviewNote = bundle.reviewNote.trim();
  }
  if (Array.isArray(bundle.verifiedFindings) && Array.isArray(paper.findings)) {
    const byId = new Map(bundle.verifiedFindings.map((vf) => [vf.id, vf]));
    for (const f of paper.findings) {
      const match = byId.get(f.id);
      if (match) {
        f.verified = Boolean(match.verified);
        if (match.page) f.page = match.page;
        if (match.note) f.verificationNote = match.note;
      }
    }
  }
  return paper;
}

export async function runAiVerification(paper, { backendId, cwd = process.cwd(), timeoutMs = 180_000, searchPath = process.env.PATH || "" } = {}) {
  const backends = detectAiBackends({ searchPath });
  const chosen = backendId
    ? backends.find((b) => b.id === backendId && b.available)
    : backends.find((b) => b.available);
  if (!chosen) {
    throw new Error("No supported AI CLI found on PATH (agy, gemini, claude, codex, grokbuild, or opencode).");
  }
  const spec = HARNESS_SPECS.find((s) => s.id === chosen.id);
  const prompt = buildPaperVerificationPrompt(paper);
  const inv = spec.buildInvocation(chosen.binaryPath, prompt);

  if (inv.stdin === null) {
    const { stdout } = await execFileAsync(inv.cmd, inv.args, { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    return { backend: chosen.id, rawOutput: stdout, bundle: extractVerificationBundle(stdout) };
  }

  const stdout = await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(inv.cmd, inv.args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      rejectPromise(new Error(`AI CLI "${chosen.id}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (d) => { out += d.toString("utf8"); });
    child.stderr.on("data", (d) => { err += d.toString("utf8"); });
    child.on("error", (e) => { clearTimeout(timer); rejectPromise(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 || out.includes("{")) resolvePromise(out);
      else rejectPromise(new Error(`AI CLI "${chosen.id}" exited ${code}: ${err.slice(0, 300)}`));
    });
    child.stdin.write(inv.stdin);
    child.stdin.end();
  });

  return { backend: chosen.id, rawOutput: stdout, bundle: extractVerificationBundle(stdout) };
}
