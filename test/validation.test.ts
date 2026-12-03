import * as assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { parsePxu } from "../src/server/parsers/pxu";
import { parseYaml } from "../src/server/parsers/yaml";
import { ValidationIssue, validationDiagnostics } from "../src/server/validation";
import { Validator } from "../src/server/validator";
import { WorkspaceIndex } from "../src/server/index";
import { defaultPythonPath, indexRoots } from "../src/server/workspace";

const PYTHON = process.env.CHECKBOX_PYTHON ?? "python3";
const skipWithoutPlainbox =
  spawnSync(PYTHON, ["-c", "import plainbox"], { stdio: "ignore" }).status !== 0 && process.env.REQUIRE_PARITY !== "1"
    ? "plainbox is not importable"
    : false;

function issue(line: number, field: string | null, severity: ValidationIssue["severity"] = "warning"): ValidationIssue {
  return { line_start: line, line_end: line, severity, kind: "wrong", message: `bad ${field}`, field };
}

function placed(text: string, yaml: boolean, issues: ValidationIssue[], existing: { start: number; end: number }[] = []) {
  const parsed = yaml ? parseYaml(text) : parsePxu(text);
  const own = existing.map((d) => ({ ...d, message: "own", severity: "error" as const }));
  return validationDiagnostics(text, parsed, issues, own).map((d) => `${d.severity} ${text.slice(d.start, d.end)}`);
}

test("plainbox issues are placed on their fields", () => {
  const pxu = "id: a\n_summary: S\nplugin: shel\n\nid: b\nplugin: shell\n  \n";
  assert.deepEqual(placed(pxu, false, [issue(3, "plugin", "error"), issue(2, "summary", "advice"), issue(5, null)]), [
    "error plugin: shel",
    "information _summary: S",
    "warning id: b",
  ]);
  // YAML origins are the unit's first line
  const yaml = "id: a\nsummary: S\nplugin: shel\n---\nid: b\nplugin: shell\n";
  assert.deepEqual(placed(yaml, true, [issue(1, "plugin"), issue(5, "plugin"), issue(5, "plugin")]), [
    "warning plugin: shel",
    "warning plugin: shell",
  ]);
});

test("plainbox errors already reported by the extension are dropped", () => {
  const text = "id: a\nplugin: shell\ndepends:\n  x\n  y\n";
  const y = text.indexOf("y");
  assert.deepEqual(placed(text, false, [issue(3, "depends", "error"), issue(3, "depends")], [{ start: y, end: y + 1 }]), [
    "warning depends:",
  ]);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "checkbox-validate-"));
const validator = new Validator(PYTHON);
after(() => {
  validator.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("validator checks unsaved contents with plainbox", { skip: skipWithoutPlainbox }, async () => {
  const managePy = path.join(tmp, "manage.py");
  fs.writeFileSync(
    managePy,
    'from plainbox.provider_manager import setup\nsetup(name="vscode-test", namespace="com.example", version="1.0", description="t")\n',
  );
  fs.mkdirSync(path.join(tmp, "units"));
  const units = path.join(tmp, "units", "jobs.pxu");
  const valid = "id: a\n_summary: A\n_purpose: P\nplugin: shell\ncommand: true\nestimated_duration: 1\nflags: simple\n";
  fs.writeFileSync(units, valid);
  const run = async (text: string, reload = false) =>
    (await validator.request({ providers: [managePy], documents: { [units]: text }, validate: [units], reload }))[units] ??
    [];

  assert.deepEqual(await run(valid, true), []);
  const bad = await run(valid.replace("plugin: shell", "plugin: shel"));
  assert.deepEqual(
    bad.map((i) => [i.severity, i.field, i.line_start]),
    [["error", "plugin", 4]],
  );
  const syntax = await run(valid + "\nid b\n");
  assert.deepEqual(
    syntax.map((i) => [i.severity, i.kind]),
    [["error", "syntax_error"]],
  );
  assert.deepEqual(await run(valid), []);
});

test("the default interpreter is the venv of `just setup`", () => {
  const root = path.join(tmp, "repo");
  fs.mkdirSync(path.join(root, ".venv", "bin"), { recursive: true });
  assert.equal(defaultPythonPath([path.join(tmp, "none")]), "python3");
  fs.writeFileSync(path.join(root, ".venv", "bin", "python3"), "");
  assert.equal(defaultPythonPath([path.join(tmp, "none"), root]), path.join(root, ".venv", "bin", "python3"));
});

test("tracked files deleted from disk are not indexed", () => {
  const root = path.join(tmp, "deleted");
  fs.mkdirSync(path.join(root, "units"), { recursive: true });
  fs.writeFileSync(path.join(root, "manage.py"), 'setup(namespace="com.example")\n');
  fs.writeFileSync(path.join(root, "units", "a.pxu"), "id: a\nplugin: shell\n");
  fs.writeFileSync(path.join(root, "units", "b.pxu"), "id: b\nplugin: shell\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("add", ".");
  // Deleted but not staged: `git ls-files` still lists it
  fs.rmSync(path.join(root, "units", "b.pxu"));
  const index = new WorkspaceIndex();
  indexRoots(index, [root]);
  assert.deepEqual([...index.files.keys()], [path.join(root, "units", "a.pxu")]);
});
