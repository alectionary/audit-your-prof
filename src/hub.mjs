import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computeCohortAnalytics } from "./analytics.mjs";
import { MANIFEST_FILENAME } from "./constants.mjs";
import { loadManifest } from "./manifest.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function getDefaultWorkspaceDir() {
  return process.env.AUDIT_YOUR_PROF_HOME
    ? resolve(process.env.AUDIT_YOUR_PROF_HOME)
    : join(homedir(), "AuditYourProf", "labs");
}

export function slugifyLabName(raw, fallback = "lab-audit") {
  const s = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || fallback;
}

export function uniqueLabDir(workspaceDir, baseSlug) {
  let candidate = join(workspaceDir, baseSlug);
  if (!existsSync(candidate)) return candidate;
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 12);
  candidate = join(workspaceDir, `${baseSlug}-${stamp}`);
  let n = 2;
  while (existsSync(candidate)) {
    candidate = join(workspaceDir, `${baseSlug}-${stamp}-${n++}`);
  }
  return candidate;
}

export async function listHubLabs({
  workspaceDir = getDefaultWorkspaceDir(),
  activeDir = null,
  examplesDir = join(PACKAGE_ROOT, "examples"),
} = {}) {
  const labs = [];
  const seen = new Set();

  const tryAdd = async (dir, kind, badge) => {
    const abs = resolve(dir);
    if (seen.has(abs) || !existsSync(join(abs, MANIFEST_FILENAME))) return;
    seen.add(abs);
    try {
      const { manifest } = await loadManifest(abs);
      const stats = computeCohortAnalytics(manifest);
      labs.push({
        dir: abs,
        title: manifest.title,
        mode: manifest.mode,
        kind,
        badge,
        updatedAt: manifest.updatedAt,
        totalWorks: stats.overall.totalWorks,
        auditedCount: stats.overall.auditedCount,
        verifiedDiscrepancyPapers: stats.overall.verifiedDiscrepancyPapers,
        excludedHomonymsCount: stats.excludedHomonymsCount,
        active: activeDir ? resolve(activeDir) === abs : false,
      });
    } catch {
      // Skip malformed manifests cleanly
    }
  };

  if (examplesDir && existsSync(examplesDir)) {
    await tryAdd(
      join(resolve(examplesDir), "meridian-lab-demo"),
      "example",
      "Demo Lab · Fictional Computational Education Lab with sample discrepancies & excluded homonyms",
    );
  }

  if (workspaceDir && existsSync(workspaceDir)) {
    const entries = await readdir(workspaceDir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      await tryAdd(join(workspaceDir, e.name), "local", "Local lab audit");
    }
  }

  return labs;
}

export async function cloneDemoIntoWorkspace(workspaceDir = getDefaultWorkspaceDir()) {
  const demoSrc = join(PACKAGE_ROOT, "examples", "meridian-lab-demo");
  await mkdir(workspaceDir, { recursive: true });
  const dest = uniqueLabDir(workspaceDir, "meridian-lab-demo");
  await cp(demoSrc, dest, { recursive: true });
  return dest;
}

export async function deleteLocalLab(targetDir, workspaceDir = getDefaultWorkspaceDir()) {
  const root = resolve(workspaceDir);
  const abs = resolve(targetDir);
  if (!abs.startsWith(root + "/") && abs !== root) {
    throw new Error("Refusing to delete a directory outside the local Audit Your Prof workspace.");
  }
  await rm(abs, { recursive: true, force: true });
  return true;
}
