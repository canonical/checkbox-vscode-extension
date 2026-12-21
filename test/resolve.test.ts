import * as assert from "node:assert/strict";
import { test } from "node:test";
import { WorkspaceIndex } from "../src/server/index";
import {
  completionCandidates,
  completionContext,
  nameCandidates,
  nameCompletionContext,
} from "../src/server/completion";
import { hoverMarkdown } from "../src/server/hover";
import { renameEdits, renameTargetAt } from "../src/server/rename";
import { resolve } from "../src/server/resolve";
import { findManifestReferences, findReferences, manifestKeysAt, targetsAt } from "../src/server/usages";
import { fileDiagnostics } from "../src/server/workspace";
import { environFixes, undeclaredEnviron } from "../src/server/environ";
import { parsePxu } from "../src/server/parsers/pxu";
import { parseYaml } from "../src/server/parsers/yaml";

const OTHER = `
unit: category
id: cat

id: res
_summary: Collect *resources*
plugin: resource

id: plain
plugin: shell

unit: template
template-resource: res
id: tpl/{name}
template-id: tpl/name
plugin: shell
flags: also-after-suspend

id: job-with-sibling
plugin: shell
_summary: Parent
siblings: [{"id": "sibling", "plugin": "resource", "_summary": "Sibling"}]
`;

function makeIndex(units: string, file = "/p/units/a.pxu") {
  const index = new WorkspaceIndex();
  index.setProvider("/p/manage.py", 'setup(name="ns:p")');
  index.setProvider("/q/manage.py", 'setup(name="other:q", namespace="ns")');
  index.updateFile("/q/units/other.pxu", OTHER);
  const entry = index.updateFile(file, units);
  // The template-engine: jinja2 error is tested in parsers.test.ts
  const messages = fileDiagnostics(index, entry)
    .filter((d) => !d.message.startsWith("Do not use template-engine"))
    .map((d) => `${units.slice(d.start, d.end)}: ${d.message}`);
  return { index, entry, messages };
}

test("valid references produce no diagnostics", () => {
  const { messages } = makeIndex(`
id: j
plugin: shell
category_id: cat
depends: plain tpl/foo
after: ns::job-with-sibling
imports: from ns import res as r
requires:
 r.x == 1 and sibling.y == 2

unit: test plan
id: tp
include:
 j
 tpl/name
 after-suspend-tpl/name
 after-suspend-tpl/.*
 pl.*
bootstrap_include: res
`);
  assert.deepEqual(messages, []);
});

test("invalid references are flagged", () => {
  const { messages } = makeIndex(`
id: j
plugin: shell
category_id: plain
depends: missing
requires: plain.x == 1
imports: from nowhere import x

unit: test plan
id: tp
include:
 nope/.*
 bad(
bootstrap_include: cat
nested_part: j
`);
  assert.deepEqual(messages.sort(), [
    "missing: unit ns::missing is not available",
    "plain: the referenced job is not a resource job",
    "x: unknown namespace nowhere",
    "plain: the referenced unit is not a category",
    "bad(: Invalid regular expression: bad(",
    "nope/.*: pattern nope/.* does not match any unit",
    "cat: the referenced unit is not a job",
    "j: the referenced unit is not a test plan",
  ].sort());
});

test("YAML units and go to definition targets", () => {
  const units = "id: y\nplugin: shell\ndepends:\n  - plain\n  - tpl/x\n";
  const { index, entry, messages } = makeIndex(units, "/p/units/y.yaml");
  assert.deepEqual(messages, []);
  const [plain, tpl] = entry.units[0].references;
  const target = resolve(index, plain).definitions[0];
  assert.equal(target.file, "/q/units/other.pxu");
  assert.equal(OTHER.slice(target.start, target.end), "plain");
  assert.equal(resolve(index, tpl).templates[0].unit.id, "ns::tpl/{name}");
});

test("Jinja placeholders in templates are not checked", () => {
  const { messages } = makeIndex(`
unit: template
template-resource: res
template-engine: jinja2
id: t/{{ name }}
plugin: shell
depends: {% if x %}nothing{% endif %}
`);
  assert.deepEqual(messages, []);
});

test("hover shows the summary of referenced units", () => {
  const { index, entry } = makeIndex(`
id: hovered
plugin: shell
requires: res.x == "1" and sibling.y == "2"
depends: plain job-with-sibling
`);
  const hover = (text: string) =>
    hoverMarkdown(index, entry.units[0].references.find((r) => r.text === text)!);
  assert.equal(hover("res"), "`ns::res`\n\nCollect \\*resources\\*");
  assert.equal(hover("sibling"), "`ns::sibling`\n\nSibling");
  assert.equal(hover("job-with-sibling"), "`ns::job-with-sibling`\n\nParent");
  assert.equal(hover("plain"), "`ns::plain`\n\n*No summary*");
});

test("imports namespaces resolve to provider declarations", () => {
  const p = 'setup(name="ns:p")';
  const q = 'setup(name="other:q", namespace="ns")';
  const { index, entry } = makeIndex("id: j\nplugin: shell\nimports: from ns import res as r\n");
  const [ref] = entry.units[0].namespaceRefs;
  assert.equal(ref.namespace, "ns");
  assert.equal(entry.text.slice(ref.start, ref.end), "ns");
  const declarations = index.namespaceDeclarations("ns").map((d) => {
    const text = d.file === "/p/manage.py" ? p : q;
    return `${d.file}:${text.slice(d.start - 6, d.end)}`;
  });
  assert.deepEqual(declarations.sort(), ['/p/manage.py:name="ns', '/q/manage.py:pace="ns']);
});

test("manifest attributes resolve to manifest entries by resource key", () => {
  const units = `
id: j
plugin: shell
imports: from com.canonical.plainbox import manifest
requires: manifest.has_x == 'True' and manifest.custom == 'True' and manifest.has_{name} == 'True'

unit: manifest entry
id: has_x

unit: manifest entry
id: other
resource-key: custom
`;
  const { index, entry } = makeIndex(units);
  const targets = entry.units[0].manifestRefs.map((ref) => {
    const [target] = index.manifestEntries(ref.key);
    return `${units.slice(ref.start, ref.end)} -> ${units.slice(target.start, target.end)}`;
  });
  assert.deepEqual(targets, ["has_x -> has_x", "custom -> other", "has_{name} -> has_x"]);
});

test("find all references of manifest entries", () => {
  const units = `
id: a
plugin: shell
imports: from com.canonical.plainbox import manifest
requires: manifest.has_x == 'True' and manifest.custom == 'True' and manifest.gone == 'True'

unit: template
template-resource: res
id: t/{name}
plugin: shell
imports: from com.canonical.plainbox import manifest
requires: manifest.has_{name} == 'True'

id: b
plugin: shell
imports: from com.canonical.plainbox import manifest
requires: manifest.has_x == 'True'

unit: manifest entry
id: has_x

unit: manifest entry
id: other
resource-key: custom
`;
  const { index, entry } = makeIndex(units);
  // Offset of the nth occurrence of text, labelled for readable assertions
  const at = (text: string, nth = 0) => {
    let offset = -1;
    for (let i = 0; i <= nth; i++) {
      offset = units.indexOf(text, offset + 1);
    }
    return { offset, label: `${offset}:${text}` };
  };
  const usages = (text: string, nth = 0, includeDeclaration = true) => {
    const keys = manifestKeysAt(index, entry, at(text, nth).offset + 1);
    return keys && findManifestReferences(index, keys, includeDeclaration).map((s) => `${s.start}:${units.slice(s.start, s.end)}`).sort();
  };
  const uses = [at("has_x").label, at("has_{name}").label, at("has_x", 1).label];
  const declaration = at("has_x", 2).label;
  // From a use, from the manifest entry id, and without the declaration
  assert.deepEqual(usages("has_x"), [...uses, declaration].sort());
  assert.deepEqual(usages("has_x", 2), [...uses, declaration].sort());
  assert.deepEqual(usages("has_x", 0, false), uses.sort());
  // resource-key differs from the id
  assert.deepEqual(usages("custom"), [at("custom").label, at("other").label].sort());
  // No manifest entry defines the key: other uses of the same key
  assert.deepEqual(usages("gone"), [at("gone").label]);
  // Not on a manifest key
  assert.equal(usages("plugin"), undefined);
});

test("parametric templates define one job per parameters record", () => {
  const yaml = `
unit: parametric template
template-id: param
id: param_{value}
flags: [simple, also-after-suspend]
_summary: Param {value}
depends: ["{depends}"]
before: [missing]
parameters:
  - value: A
    depends: plain
  - value: B
    depends: param_A
  - value: C
    depends: gone
---
unit: test plan
id: tp
include:
  - param_C
  - after-suspend-param_B
  - param
  - param_D
`;
  const { index, entry, messages } = makeIndex(yaml, "/p/units/a.yaml");
  assert.deepEqual(
    entry.units.map((u) => `${u.kind} ${u.id}`),
    ["parametric template ns::param_{value}", "job ns::param_A", "job ns::param_B", "job ns::param_C", "test plan ns::tp"],
  );
  // Instances point at the template's lines and render summaries
  const [def] = index.definitions("ns::param_B");
  assert.equal(yaml.slice(def.start, def.end), "param_{value}");
  assert.equal(def.summary, "Param B");
  assert.equal(index.definitions("ns::after-suspend-param_C").length, 1);
  // Rendered references resolve; shared lines are reported once
  assert.deepEqual(messages, [
    "missing: unit ns::missing is not available",
    "{depends}: unit ns::gone is not available",
    "param_D: unit ns::param_D is not available",
  ]);
  // Go to definition / find references on the shared depends line
  const offset = yaml.indexOf("{depends}") + 1;
  const targets = targetsAt(index, entry, offset)!;
  assert.deepEqual(targets.definitions.map((d) => d.id).sort(), ["ns::param_A", "ns::plain"]);

  const pxu = `
unit: parametric template
template-id: px
id: px_{n}
plugin: shell
depends: px_{m}
parameters: [{"n": 1, "m": 1}, {"n": 2}]
`;
  const { messages: pxuMessages, entry: pxuEntry } = makeIndex(pxu);
  assert.deepEqual(pxuEntry.units.map((u) => u.id), ["ns::px_{n}", "ns::px_1"]);
  assert.deepEqual(pxuMessages, ["parameters: parameter m is missing in parameters record 2"]);
});

test("environment variables used in command must be declared in environ", () => {
  const { entry, messages } = makeIndex(`
id: env
plugin: shell
environ: OTG, DECLARED
command:
 echo "$OTG $DECLARED \${MISSING:-x} it's $IN_DQ" $(cat "$IN_SUB")
 awk '{ print $1, $SINGLE }' \\$ESCAPED $PLAINBOX_SESSION_SHARE $SNAP_NAME $1 $? \${#ARR[@]}
 # $COMMENT
 IFS= read -r line; for f in *; do echo "$line $f"; done; X=1; echo $X
 cat <<'EOF'
 $QUOTED_DOC
 EOF
 python3 <<EOF
 print('$UNQUOTED_DOC')
 EOF
`);
  assert.deepEqual(messages, [
    "MISSING: Environment variable MISSING is not declared in environ",
    "IN_DQ: Environment variable IN_DQ is not declared in environ",
    "IN_SUB: Environment variable IN_SUB is not declared in environ",
    "ARR: Environment variable ARR is not declared in environ",
    "UNQUOTED_DOC: Environment variable UNQUOTED_DOC is not declared in environ",
  ]);
  assert.ok(entry.units[0].problems.every((p) => p.severity === "warning"));

  const yaml = makeIndex(
    `
unit: parametric template
template-id: p
id: p_{num}
plugin: shell
environ: [A]
command: |
  echo "$A $B {num}"
parameters:
  - num: 1
  - num: 2
`,
    "/p/units/a.yaml",
  );
  assert.deepEqual(yaml.messages, ["B: Environment variable B is not declared in environ"]);
});

test("resource expressions rejected by plainbox are flagged", () => {
  const { entry, messages } = makeIndex(`
id: ops
plugin: shell
command: true
requires:
 res.a not in ('x-y', "not z") and res.b is not None and 1 < res.n <= 3
 res.v > 1e-5 or res.w == 0x1e
 not res.a == 'x' or res.b != 'not'
 res.n + 1 > 2 and res.n > -1 and res.n ** 2 >= 4 and res.n // 2 != ~1
 res.a | res.b
 res.a[0] == 'x' and res.b.lower() == 'y'
 foo(res.a) and len(res.b) > 1 and res.a in {'x'}
 res.a == 'x' if res.b else 'y'
 res.a == f'{res.c}'
 res.a = 'x'
 res.a == 'x
 1 == 1
 len(res.a) > 1
 res.a == 'p or q'
 res.a == 'x' and res.b == 'p and q' or res.c == 'r'
 (res.a == 'p or q')
`);
  assert.deepEqual(messages, [
    "not: Unary 'not' is not supported in requires; use 'not in', '!=' or 'is not' instead",
    "+: Operator '+' is not supported in requires",
    "-: Unary operator '-' is not supported in requires",
    "**: Operator '**' is not supported in requires",
    "//: Operator '//' is not supported in requires",
    "~: Unary operator '~' is not supported in requires",
    "|: Operator '|' is not supported in requires",
    "[0]: Subscripts are not supported in requires",
    "foo: Function 'foo' is not supported in requires; only len, bool, int and float can be called",
    "{'x'}: Sets are not supported in requires; use a list or a tuple",
    "if: Conditional expressions are not supported in requires",
    "f'{res.c}': f-strings are not supported in requires",
    "=: Syntax error in requires: assignments are not supported, use '==' to compare",
    "'x: Syntax error in requires: unterminated string literal",
    "1 == 1: Expression in requires does not reference any resource",
    "len(res.a) > 1: Expression in requires does not reference any resource",
    `res.a == 'p: Without parentheses, plainbox evaluates this line by splitting it at the last 'or', and "res.a == 'p" fails: Syntax error in requires: unterminated string literal. Wrap the expression in parentheses`,
    `res.a == 'x' and res.b == 'p: Without parentheses, plainbox evaluates this line by splitting it at the last 'and', and "res.a == 'x' and res.b == 'p" fails: Syntax error in requires: unterminated string literal. Wrap the expression in parentheses`,
  ]);
  assert.ok(entry.units[0].problems.every((p) => p.severity === "error"));

  const template = makeIndex(`
unit: template
template-resource: res
template-filter: res.a == 'x' and not res.b
id: t_{a}
plugin: shell
command: true
requires: res.n > {min} and res.a in {{'x'}}
`);
  assert.deepEqual(template.messages, [
    "not: Unary 'not' is not supported in template-filter; use 'not in', '!=' or 'is not' instead",
    "{{'x'}}: Sets are not supported in requires; use a list or a tuple",
  ]);

  // Placeholders are rendered before plainbox checks template requires
  const jinja = makeIndex(`
unit: template
template-resource: res
template-engine: jinja2
id: j_{{ a }}
plugin: shell
command: true
requires:
 res.a == {{ a | lower }} and res.b == "{{ b }}" {# comment #}
 {{ a }}.ready == 'yes'
 {% if b %}res.b == 'x'{% endif %}
`);
  assert.deepEqual(jinja.messages, []);
});

test("quick fix declares environment variables in environ", () => {
  const apply = (text: string, format: "pxu" | "yaml", name: string, title = `Declare ${name} in environ`) => {
    const at = text.indexOf(`$${name}`) + 1;
    const fix = environFixes(text, format, at, at).find((f) => f.title === title);
    assert.ok(fix, `no fix "${title}"`);
    const result = text.slice(0, fix.edit.start) + fix.edit.newText + text.slice(fix.edit.end);
    const unit = (format === "pxu" ? parsePxu(result) : parseYaml(result)).units[0];
    assert.deepEqual(undeclaredEnviron(unit), [], result);
    return result;
  };
  // No environ: new field before command, in the command's indentation
  assert.equal(apply("id: a\ncommand: echo $X\n", "pxu", "X"), "id: a\nenviron: X\ncommand: echo $X\n");
  assert.equal(
    apply("id: a\ncommand: |\n  echo $X\n", "yaml", "X"),
    "id: a\nenviron:\n  - X\ncommand: |\n  echo $X\n",
  );
  // Existing values keep their style
  assert.equal(apply("id: a\nenviron: A B\ncommand: echo $X\n", "pxu", "X"), "id: a\nenviron: A B X\ncommand: echo $X\n");
  assert.equal(apply("environ: A, B\ncommand: echo $X\n", "pxu", "X"), "environ: A, B, X\ncommand: echo $X\n");
  assert.equal(apply("environ:\n A\n B\ncommand: echo $X\n", "pxu", "X"), "environ:\n A\n B X\ncommand: echo $X\n");
  assert.equal(apply("environ: [A]\ncommand: echo $X\n", "yaml", "X"), "environ: [A, X]\ncommand: echo $X\n");
  assert.equal(apply("environ: []\ncommand: echo $X\n", "yaml", "X"), "environ: [X]\ncommand: echo $X\n");
  assert.equal(
    apply("environ:\n  - A\ncommand: echo $X\n", "yaml", "X"),
    "environ:\n  - A\n  - X\ncommand: echo $X\n",
  );
  // All at once
  assert.equal(
    apply("id: a\ncommand: echo $X $Y $X\n", "pxu", "Y", "Declare all undeclared variables in environ (X, Y)"),
    "id: a\nenviron: X Y\ncommand: echo $X $Y $X\n",
  );
  // No fix away from a warning
  assert.deepEqual(environFixes("id: a\ncommand: echo $X\n", "pxu", 0, 0), []);
});

test("completion context in test plan include and nested_part", () => {
  const context = (text: string, file = "/p/units/tp.pxu") => {
    const offset = text.indexOf("|");
    const source = text.replace("|", "");
    const { entry } = makeIndex(source, file);
    const unit = [...entry.units].reverse().find((u) => u.start <= offset);
    const found = completionContext(source, offset, unit);
    return found && `${found.field}:${found.prefix}`;
  };
  const plan = "unit: test plan\nid: tp\n";
  assert.equal(context(`${plan}include: pl|`), "include:pl");
  assert.equal(context(`${plan}include:\n  plain\n  ns::pl|\n`), "include:ns::pl");
  assert.equal(context(`${plan}include:\n  plain certification_status=bl|`), undefined);
  assert.equal(context(`${plan}nested_part: a b|`), "nested_part:b");
  assert.equal(context(`${plan}bootstrap_include:\n  res pl|`), "bootstrap_include:pl");
  assert.equal(context(`${plan}exclude: pl|`), "exclude:pl");
  assert.equal(context(`${plan}mandatory_include: pl|`), undefined);
  assert.equal(context("id: j\ninclude: pl|"), undefined);
  assert.equal(context(`${plan}include:\n  - pl|\n`, "/p/units/tp.yaml"), "include:pl");
});

test("template-resource completion offers resource jobs and imports", () => {
  const text = `
unit: template
template-imports: from ns import res as alias
template-resource: |
id: t/{x}
plugin: shell

unit: parametric template
template-id: pt
id: pt_{x}
plugin: shell
template-resource: |
parameters: [{"x": 1}]
`;
  const source = text.replaceAll("|", "");
  const { index, entry } = makeIndex(source);
  const contextAt = (offset: number) => {
    const unit = [...entry.units].reverse().find((u) => u.start <= offset);
    return { unit, context: completionContext(source, offset, unit) };
  };
  const first = contextAt(text.indexOf("|"));
  assert.deepEqual(first.context, { field: "template-resource", prefix: "", start: text.indexOf("|") });
  const labels = completionCandidates(index, first.context!, "ns", first.unit).map((c) => `${c.kind}:${c.label}`);
  assert.equal(labels[0], "import:alias");
  assert.ok(labels.includes("job:res") && labels.includes("job:sibling"));
  assert.ok(!labels.includes("job:plain"));
  // Parametric templates cannot have a template-resource
  assert.equal(contextAt(text.lastIndexOf("|") - 1).context, undefined);
});

test("requires completion lists imports, resources of the namespace", () => {
  const text = `id: j
plugin: shell
imports:
  - from zz import zres as z
  - from ns import res
requires:
  - z.x == 'a|' and r|
  - |
---
unit: template
template-resource: zz::zres
template-imports: from ns import plain as p
id: t/{x}
plugin: shell
template-filter: |
`;
  const source = text.replace(/\|/g, "");
  const offsets: number[] = [];
  for (let i = text.indexOf("|"); i !== -1; i = text.indexOf("|", i + 1)) {
    offsets.push(i - offsets.length);
  }
  const { index, entry } = makeIndex(source, "/p/units/r.yaml");
  index.setProvider("/z/manage.py", 'setup(name="zz:z")');
  index.updateFile("/z/units/z.pxu", "id: zres\nplugin: resource\n_summary: Z\n\nid: zother\nplugin: resource\n");
  const at = (offset: number) => {
    const unit = [...entry.units].reverse().find((u) => u.start <= offset);
    const context = nameCompletionContext(source, offset, unit);
    return context && { context, labels: nameCandidates(index, unit!, context).map((c) => `${c.kind}:${c.label}`) };
  };
  // Inside a string: nothing
  assert.equal(at(offsets[0]), undefined);
  const typed = at(offsets[1])!;
  assert.deepEqual(typed.context, { field: "requires", prefix: "r", start: offsets[1] - 1 });
  assert.deepEqual(typed.labels.slice(0, 2), ["import:z", "import:res"]);
  assert.ok(typed.labels.includes("job:sibling") && !typed.labels.includes("function:len"));
  // Not a resource job, or not in the job's namespace without an import
  assert.ok(!typed.labels.includes("job:plain") && !typed.labels.includes("job:zother"));
  // A new YAML list element
  assert.equal(at(offsets[2])!.context.prefix, "");
  // template-filter: template-imports and the template-resource namespace
  const filter = at(offsets[3])!.labels;
  assert.ok(filter.includes("import:p") && filter.includes("job:zres") && filter.includes("job:zother"));
  assert.ok(!filter.includes("job:res"));
});

test("completion candidates by field", () => {
  const { index } = makeIndex("unit: test plan\nid: tp\n\nid: manual-job\nplugin: manual\n");
  const labels = (field: "include" | "bootstrap_include" | "nested_part", prefix = "") =>
    completionCandidates(index, { field, prefix, start: 0 }, "ns")
      .map((c) => `${c.kind}:${c.label}`)
      .sort();
  assert.deepEqual(labels("nested_part"), ["test plan:tp"]);
  const include = labels("include");
  for (const expected of ["job:plain", "job:res", "job:sibling", "template:tpl/name", "template:after-suspend-tpl/name"]) {
    assert.ok(include.includes(expected), expected);
  }
  assert.ok(!include.some((label) => label.endsWith(":cat") || label.endsWith(":tp")));
  assert.ok(labels("include", "ns::").includes("job:ns::plain"));
  const bootstrap = labels("bootstrap_include");
  assert.ok(bootstrap.includes("job:res") && bootstrap.includes("job:plain"));
  assert.ok(include.includes("job:manual-job") && !bootstrap.includes("job:manual-job"));
  assert.ok(!bootstrap.some((label) => label.startsWith("template:") || label.endsWith(":tp")));
});

test("find all references from a definition or a reference", () => {
  const units = `
unit: test plan
id: tp
include:
  plain
  pl.*
  tpl/name
nested_part: tp

id: j
plugin: shell
depends: plain
`;
  const { index, entry } = makeIndex(units);
  const other = index.files.get("/q/units/other.pxu")!;
  const found = (from: typeof entry, text: string, offset: number, declaration = false) => {
    const targets = targetsAt(index, from, offset)!;
    return findReferences(index, targets, declaration)
      .map((s) => `${s.file === entry.file ? "a" : "other"}:${index.files.get(s.file)!.text.slice(s.start, s.end)}`)
      .sort();
  };
  // On the id of the definition
  const plainAt = OTHER.indexOf("id: plain") + 4;
  assert.deepEqual(found(other, OTHER, plainAt), ["a:pl.*", "a:plain", "a:plain"]);
  assert.deepEqual(found(other, OTHER, plainAt, true), ["a:pl.*", "a:plain", "a:plain", "other:plain"]);
  // On a reference: same targets
  assert.deepEqual(found(entry, units, units.indexOf("depends: plain") + 10), ["a:pl.*", "a:plain", "a:plain"]);
  // Templates: by template-id and by matching pattern
  assert.deepEqual(found(other, OTHER, OTHER.indexOf("id: tpl/") + 4), ["a:tpl/name"]);
  assert.deepEqual(found(entry, units, units.indexOf("id: tp\n") + 4), ["a:tp"]);
  assert.equal(targetsAt(index, entry, units.indexOf("include:")), undefined);
});

test("rename a unit id and its references across providers", () => {
  const units = `
unit: test plan
id: tp
include:
  plain certification-status=blocker
  pl.*
  after-suspend-res
nested_part: tp

id: j
plugin: shell
depends: plain ns::plain
imports: from ns import res as r
requires: r.x == 1 and res.y == 2
`;
  const { index, entry } = makeIndex(units);
  index.setProvider("/z/manage.py", 'setup(name="zz:z")');
  index.updateFile("/z/units/z.yaml", "id: z\nplugin: shell\ndepends:\n  - ns::plain\n  - plain\n");
  const other = index.files.get("/q/units/other.pxu")!;
  const rename = (from: typeof entry, offset: number, newName: string) => {
    const target = renameTargetAt(index, from, offset);
    assert.ok(typeof target !== "string", String(target));
    const edits = renameEdits(index, target.definition, newName);
    if (typeof edits === "string") {
      return edits;
    }
    const result = new Map<string, string>();
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      const text = result.get(edit.file) ?? index.files.get(edit.file)!.text;
      result.set(edit.file, text.slice(0, edit.start) + edit.newText + text.slice(edit.end));
    }
    return result;
  };
  // From a reference; partial and qualified forms are kept, patterns and other namespaces are not touched
  const fromRef = rename(entry, units.indexOf("ns::plain") + 5, "ns::renamed") as Map<string, string>;
  assert.match(fromRef.get("/q/units/other.pxu")!, /\nid: renamed\n/);
  assert.match(fromRef.get(entry.file)!, /\n  renamed certification-status=blocker\n  pl\.\*\n/);
  assert.match(fromRef.get(entry.file)!, /depends: renamed ns::renamed\n/);
  assert.equal(fromRef.get("/z/units/z.yaml"), "id: z\nplugin: shell\ndepends:\n  - ns::renamed\n  - plain\n");
  // A resource: requires names and imports change, import aliases don't
  const res = rename(other, OTHER.indexOf("id: res") + 4, "res2") as Map<string, string>;
  assert.match(res.get(entry.file)!, /imports: from ns import res2 as r\nrequires: r\.x == 1 and res2\.y == 2/);
  assert.match(res.get("/q/units/other.pxu")!, /template-resource: res2\n/);
  assert.equal(
    rename(other, OTHER.indexOf("id: res") + 4, "res-2"),
    "'res-2' can't be used in requires: resource names must be Python identifiers",
  );
  assert.equal(rename(other, OTHER.indexOf("id: res") + 4, "plain"), "A unit with id 'ns::plain' already exists");
  // Explicit after-suspend references follow the job
  const suspended = `
id: sus
plugin: shell
flags: also-after-suspend

id: k
plugin: shell
depends: after-suspend-sus
`;
  const sus = makeIndex(suspended, "/p/units/s.pxu");
  const target = renameTargetAt(sus.index, sus.entry, suspended.indexOf("id: sus") + 4);
  assert.ok(typeof target !== "string");
  const edits = renameEdits(sus.index, target.definition, "woke");
  assert.ok(typeof edits !== "string");
  assert.deepEqual(edits.map((e) => `${suspended.slice(e.start, e.end)}>${e.newText}`).sort(), [
    "after-suspend-sus>after-suspend-woke",
    "sus>woke",
  ]);
});

test("rename ids with regex metacharacters written as they are in test plans", () => {
  const units = `
id: log.txt
plugin: shell

unit: test plan
id: tp
include:
  log.txt
  ns::log.txt
  log..xt
`;
  const { index, entry } = makeIndex(units);
  const target = renameTargetAt(index, entry, units.indexOf("  ns::log.txt") + 8);
  assert.ok(typeof target !== "string");
  const edits = renameEdits(index, target.definition, "out.txt");
  assert.ok(typeof edits !== "string");
  const lines = edits.map((e) => units.slice(units.lastIndexOf("\n", e.start) + 1, units.indexOf("\n", e.end)));
  assert.deepEqual(lines.sort(), ["  log.txt", "  ns::log.txt", "id: log.txt"]);
  assert.equal(
    renameTargetAt(index, entry, units.indexOf("log..xt") + 1),
    "Regular expression patterns can't be renamed",
  );
});

test("rename refuses templates, instances, generated ids and patterns", () => {
  const units = `
unit: test plan
id: tp
include:
  pl.*
  tpl/name
depends: sibling
`;
  const { index, entry } = makeIndex(units);
  const other = index.files.get("/q/units/other.pxu")!;
  const why = (from: typeof entry, offset: number) => renameTargetAt(index, from, offset);
  assert.equal(why(entry, units.indexOf("pl.*") + 1), "Regular expression patterns can't be renamed");
  assert.equal(why(entry, units.indexOf("tpl/name") + 1), "Templates can't be renamed yet");
  assert.equal(why(other, OTHER.indexOf("id: tpl/") + 4), "Templates can't be renamed yet");
  assert.equal(
    why(other, OTHER.indexOf('"sibling"') + 2),
    "Generated ids can't be renamed: rename the job that defines them",
  );
  const yaml = `unit: parametric template
id: param_{value}
plugin: shell
parameters:
  - value: A
---
unit: test plan
id: tp
include:
  - param_A
`;
  const param = makeIndex(yaml, "/p/units/param.yaml");
  const at = (text: string) => renameTargetAt(param.index, param.entry, yaml.indexOf(text) + 2);
  assert.equal(at("param_{"), "Templates can't be renamed yet");
  assert.equal(at("param_A\n"), "Template instances can't be renamed yet");
});

test("rename a manifest entry renames its resource key", () => {
  const units = `
id: j
plugin: shell
imports: from com.canonical.plainbox import manifest
requires: manifest.has_x == 'True'

unit: manifest entry
id: has_x
_name: X
`;
  const { index, entry } = makeIndex(units);
  const target = renameTargetAt(index, entry, units.indexOf("id: has_x") + 5);
  assert.ok(typeof target !== "string");
  const edits = renameEdits(index, target.definition, "has_y");
  assert.ok(typeof edits !== "string");
  assert.deepEqual(edits.map((e) => units.slice(e.start, e.end) + ">" + e.newText).sort(), [
    "has_x>has_y",
    "has_x>has_y",
  ]);
});

test("exclude completion lists units included by the plan and its nested parts", () => {
  const units = `
unit: test plan
id: tp
include:
  plain
  tpl/name
  job-with.*
nested_part: tp2
exclude: |

unit: test plan
id: tp2
include: res
nested_part: tp
`;
  const { index, entry } = makeIndex(units);
  const plan = entry.units[0];
  const labels = completionCandidates(index, { field: "exclude", prefix: "", start: 0 }, "ns", plan)
    .map((c) => `${c.kind}:${c.label}`)
    .sort();
  assert.deepEqual(labels, ["job:job-with-sibling", "job:plain", "job:res", "template:tpl/name"]);
});
