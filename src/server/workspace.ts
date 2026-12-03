/**
 * Discover provider and unit files on disk and compute diagnostics.
 */

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { FileEntry, WorkspaceIndex } from "./index";
import { unitFormat } from "./namespace";
import { MANIFEST_RESOURCE } from "./references";
import { resolve } from "./resolve";
import { resourceKeys } from "./resourceKeys";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "build",
  ".tox",
  "venv",
  ".venv",
  "parts",
  "stage",
  "prime",
  "__pycache__",
]);

function walk(root: string, out: string[]) {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
}

/**
 * Contents of a file, or undefined when it cannot be read (for example a
 * file deleted since it was listed: `git ls-files` keeps listing tracked
 * files until the deletion is staged).
 */
export function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** Tracked and untracked-but-not-ignored files, or a filtered walk. */
export function listFiles(root: string): string[] {
  try {
    const output = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return output
      .split("\0")
      .filter((f) => f)
      .map((f) => path.join(root, f));
  } catch {
    const out: string[] = [];
    walk(root, out);
    return out;
  }
}

export function isManagePy(file: string): boolean {
  return path.basename(file) === "manage.py";
}

/** Index all providers and unit files found under the given roots. */
/**
 * Interpreter used when `checkbox.pythonPath` is empty: the venv that
 * `just setup` creates at the Checkbox root, else python3 on PATH.
 */
export function defaultPythonPath(roots: string[]): string {
  for (const root of roots) {
    const venv = path.join(root, ".venv", "bin", "python3");
    if (fs.existsSync(venv)) {
      return venv;
    }
  }
  return "python3";
}

export function indexRoots(index: WorkspaceIndex, roots: string[]) {
  const files = roots.flatMap(listFiles);
  for (const file of files.filter(isManagePy)) {
    const text = readText(file);
    if (text !== undefined) {
      index.setProvider(file, text);
    }
  }
  for (const file of files) {
    if (unitFormat(file) && index.isUnitFile(file)) {
      const text = readText(file);
      if (text !== undefined) {
        index.updateFile(file, text);
      }
    }
  }
}

export interface OffsetDiagnostic {
  start: number;
  end: number;
  message: string;
  severity: "error" | "warning";
}

export function fileDiagnostics(index: WorkspaceIndex, entry: FileEntry): OffsetDiagnostic[] {
  const result: OffsetDiagnostic[] = entry.parseErrors.map((e) => ({ ...e, severity: "error" }));
  for (const unit of entry.units) {
    result.push(...unit.problems);
    for (const ref of unit.references) {
      const problem = resolve(index, ref).problem;
      if (problem) {
        result.push({ start: ref.start, end: ref.end, ...problem });
      }
    }
    for (const attr of unit.resourceAttrs) {
      const expression = attr.field === "requires" || attr.field === "template-filter";
      if (!expression || attr.target === MANIFEST_RESOURCE || attr.key.includes("{")) {
        continue;
      }
      const { keys, complete } = resourceKeys(index, attr.target);
      if (complete && !keys.get(attr.key)?.some((s) => s.kind !== "usage")) {
        result.push({
          start: attr.start,
          end: attr.end,
          message: `Resource ${attr.target} never prints key '${attr.key}'`,
          severity: "warning",
        });
      }
    }
  }
  // Jobs of a parametric template share its lines
  const seen = new Set<string>();
  return result.filter((d) => {
    const key = `${d.start}:${d.end}:${d.message}`;
    return !seen.has(key) && seen.add(key);
  });
}
