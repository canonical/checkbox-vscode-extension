# vscode-checkbox — Agent Instructions

This repository is a VS Code extension (TypeScript) with a language server for
[Checkbox](https://github.com/canonical/checkbox) unit files. The server
provides go to definition, find all references, rename, hover, completion,
diagnostics (unit references, `requires` expressions, resource keys,
`environ`, `template-engine: jinja2`, and `manage.py validate` through
plainbox) and a quick fix for `environ`. README.md is the user-facing
feature list; keep it in sync.

The Checkbox checkout used for development and tests is `../checkbox`
(canonical/checkbox). Its own rules are in `../checkbox/AGENTS.md`.

## Layout

- `src/client/extension.ts` starts the language client.
- `src/server/server.ts` connects the LSP handlers: document sync, watched
  files, diagnostics, definition, references, rename, hover, completion and
  code actions.
- `src/server/workspace.ts` lists files (`listFiles`: `git ls-files -co
  --exclude-standard`, else a filtered walk), indexes roots
  (`indexRoots`), builds the extension's diagnostics (`fileDiagnostics`),
  reads files (`readText`) and picks the default interpreter
  (`defaultPythonPath`).
- `src/server/model.ts` defines the parsed shapes (`RawUnit`, `Field`,
  `FieldValue`, `ValueLine` with document offsets).
- `src/server/environ.ts` finds variables a `command` expands but `environ`
  does not declare, and builds the quick fix edits.
- `src/server/namespace.ts` finds where each provider declares its namespace,
  which go to definition on `imports` namespaces uses.
- `WorkspaceIndex.manifestEntries` finds `manifest entry` units by resource
  key, for go to definition on `manifest.<key>` in resource expressions.
- `src/server/completion.ts` finds the test plan field at the cursor from the
  text (the line being typed may not parse yet) and lists candidate ids that
  pass the field's constraint (`satisfies` in `resolve.ts`). For `exclude`,
  `includedUnits` lists what the plan's `include` and, recursively, its
  `nested_part` plans select, mirroring plainbox
  `TestPlanUnit.get_qualifier`.
- Names in `requires` and `template-filter` resolve like plainbox
  `ResourceExpression`: an `imports` alias (`template-imports` for filters)
  wins, otherwise the name is a partial id in the implicit namespace (the
  provider's, or the `template-resource` namespace for filters).
  `UnitInfo.resourceScopes` records both per field; `nameCandidates` and
  `resourceProgram` (`references.ts`) must agree on them.
- `src/server/usages.ts` implements find all references. It checks every
  reference with `refersTo` (`resolve.ts`), which must give the same answer
  as `resolve()` restricted to the targets; it only exists because resolving
  every regex pattern against every id is too slow. Manifest entries are
  handled separately (`manifestKeysAt`, `findManifestReferences`): they are
  used through `manifest.<key>` by resource key, not by unit id.
- `src/server/rename.ts` renames a unit id. `renameTargetAt` refuses
  templates, template instances (their id is not written as such), generated
  ids and regex patterns. `renameEdits` edits only references whose written
  text is the old id, partial or qualified (`idOffset`), so `imports` aliases
  are left alone. Test plan entries with metacharacters are patterns
  (`classifyPattern`) but are renamed when written as the id (`isLiteral`).
- `src/server/hover.ts` builds the hover text (id and summary of each target).
- `src/server/parsers/{pxu,yaml}.ts` parse unit records and keep the document
  offset of every field.
- `src/server/syntax.ts` holds tokenizers that mirror `plainbox.impl.xparsers`,
  `xscanners` and `resource`.
- `src/server/references.ts` extracts unit identity, generated ids and
  references. Its `FIELD_CLASSES` table classifies every plainbox field.
- `src/server/index.ts` is the workspace index, and `resolve.ts` resolves
  references and applies constraints.
- `scripts/dump_units.py` is the plainbox oracle used by the parity test.
- `src/server/resourceKeys.ts` lists the keys a resource job prints
  (`resourceKeys`). Sources are the job command (`shellOutput.ts`, a
  lenient shell reader), provider `bin/` scripts it runs (shell scripts
  are read recursively; Python scripts come from `WorkspaceIndex.scriptKeys`)
  and `UnitInfo.resourceAttrs` (usage in other units).
- `scripts/resource_keys.py` is the stdlib-only Python AST helper. The server
  runs it on the Python scripts of resource jobs (`analyseScripts`) and again
  when a `bin/` file changes. `--explain` shows why a script is incomplete.
- `src/server/jinja.ts` reports `template-engine: jinja2` (any unit kind:
  plainbox renders Jinja2 in plain jobs too). Tests that use Jinja2
  fixtures for other checks filter this error out (`makeIndex`).
- `scripts/validate_units.py` is a persistent plainbox worker (JSON lines on
  stdin/stdout, client in `validator.ts`). It loads every provider of the
  index (`WorkspaceIndex.managePys()`, never a `manage.py` glob: build and
  snap copies give duplicate ids), swaps in unsaved buffers and runs
  `unit.check(live=True)`. `validation.ts` maps issues to fields by name
  (YAML origins only point at the unit) and drops plainbox errors that the
  extension already reports. `dump_units.py` shares its `load_provider`.

## Tests

- `test/parsers.test.ts`: PXU/YAML parsing, syntax helpers, unit-level
  problems (e.g. Jinja2).
- `test/resolve.test.ts`: resolution, diagnostics, completion, rename,
  references and resource expressions on in-memory providers
  (`makeIndex`).
- `test/resourceKeys.test.ts`: shell output reader and
  `scripts/resource_keys.py` (needs python3).
- `test/validation.test.ts`: `validationDiagnostics` placement, the
  `validate_units.py` worker (needs plainbox), `defaultPythonPath`, and
  indexing with deleted tracked files.
- `test/repo.test.ts`: no false errors on `../checkbox`
  (`test/checkbox-repo.ts` locates it).
- `test/parity.test.ts`: TypeScript extraction versus `dump_units.py`.

Tests that need python3, plainbox or the checkout are skipped without them,
unless `REQUIRE_PARITY=1` (CI sets it).

## Commands

```bash
npm ci
npm run lint   # type-check
npm test       # compile, then run node:test suites in out/test
# Repository and parity tests use the Checkbox checkout in $CHECKBOX_REPO
# (default ../checkbox)
CHECKBOX_PYTHON=../checkbox/.venv/bin/python3 REQUIRE_PARITY=1 npm test
npm run package  # build the .vsix with vsce
```

`../checkbox/.venv` is the venv that `just setup` creates in the checkout
(checkbox-ng installed editable). It has no `black`; use another black for
`scripts/*.py`. Run plainbox experiments from `../checkbox/checkbox-ng`
with that interpreter.

To check a change end to end, drive the built server
(`node out/src/server/server.js --stdio`) with `vscode-jsonrpc` from
`node_modules`: send `initialize` with `rootUri` set to `../checkbox`,
answer `workspace/configuration` (e.g. `{ pythonPath: "" }`), open a
document with `textDocument/didOpen` (optionally edited to trigger a
diagnostic) and read `textDocument/publishDiagnostics` or the result of
the request under test. Validation diagnostics arrive a few seconds after
the others.

## Workflow

- Every feature or fix comes with focused tests, a check against the real
  `../checkbox` checkout, and updates to README.md (user-facing),
  AGENTS.md (this file) and CHANGELOG.md. CHANGELOG entries accumulate under
  the unreleased version at the top.
- Do not commit; the maintainer reviews and commits. Do not write PR
  descriptions.
- Do not switch branches or modify files in `../checkbox`; it may hold
  the maintainer's work in progress (for example deleted, unstaged files).
- Do not run Prettier on whole files: lines go up to about 120 columns and
  reformatting rewrites unrelated code.
- Release: bump `version` in package.json, then push a tag `v<version>`;
  `.github/workflows/release.yaml` checks the tag matches, tests and
  publishes the `.vsix`.

## Pitfalls

- `git ls-files` keeps listing tracked files that were deleted until the
  deletion is staged, and watched-file events can arrive after a file is
  gone. Read files from disk with `readText` (undefined when missing) and
  treat a missing file as deleted; never call `fs.readFileSync` on a listed
  path directly.
- The `.vsix` only ships the files `.vscodeignore` allows. A new Python
  helper under `scripts/` needs a `!scripts/<name>.py` line, or it works
  in tests but is missing from the installed extension (check with
  `npx vsce ls`).
- `checkbox.pythonPath` defaults to `<workspace folder>/.venv/bin/python3`
  when it exists, else `python3`. It is resolved in `reindex`, which runs
  at startup and on configuration changes only.
- The validator (`Validator`) is recreated on every `reindex`. When its
  process exits (typically plainbox not importable), validation is disabled
  until the next `reindex`; other features keep working. Watched-file
  changes set `reloadValidation` so the worker reloads files from disk.
  Only open documents are validated and get diagnostics.
- plainbox validation needs all providers loaded together: a single
  `manage.py validate` reports bogus "unit X is not available" errors for
  units of sibling providers.
- plainbox renders Jinja2 for any unit with `template-engine: jinja2`, not
  only templates (`Unit._get_record_value_leaf`).

## Rules

- plainbox is the source of truth. Each mirrored function names the plainbox
  function it mirrors. When you change semantics, also update
  `scripts/dump_units.py` if needed, and keep `test/parity.test.ts` green.
- When plainbox gains a unit field, classify it in `FIELD_CLASSES`. The
  parity test fails until you do.
- Avoid false positives. When resolution is unsure, especially for
  templates, do not report.
- `extractUnits` expands parametric templates into job instances, mirroring
  `ParametricTemplateUnit.instantiate_jobs`. Instances share lines with the
  template, so lookups by offset must consider every unit at that offset.
- `resourceExpression.ts` mirrors `ResourceExpression`: a Python
  expression parser (`ast.parse`), a visitor with the
  `ResourceNodeVisitor` whitelist (it does not recurse into calls, into
  attributes of non-names or into rejected nodes), the no-resource check
  and the `" or "`/`" and "` split of `evaluate`. Lines that crash plainbox
  (calls on non-names) are not reported. When changing it, compare the
  verdicts with plainbox on fuzzed expressions; statements (`;`, `=`) may
  differ in kind (syntax error versus code not allowed) only.
- `environ.ts` is an extension-only lint with no plainbox counterpart. Keep
  its shell scan lenient: when unsure whether a name is assigned, do not
  report it.
- A resource key set is `complete` only when every printed key is known:
  every command is understood and every script analysed completely. Usage
  never makes a set complete. The unknown-key warning and hiding usage-only
  completions rely on it, so when unsure, mark the set incomplete.
  Keys of a printed dict found from `record["key"] = ...` assignments are
  only a subset of the keys at runtime, so they never make a set complete.
- Do not add runtime dependencies without need. The tests use `node:test`.
- Format `scripts/*.py` with `black --line-length 79`.
