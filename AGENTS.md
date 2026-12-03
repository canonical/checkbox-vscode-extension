# vscode-checkbox — Agent Instructions

This repository is a VS Code extension (TypeScript) with a language server for
[Checkbox](https://github.com/canonical/checkbox) unit files. The server
provides go to definition, find all references, rename, hover, completion
and diagnostics for unit references.

## Layout

- `src/client/extension.ts` starts the language client.
- `src/server/server.ts` connects the LSP handlers: document sync, watched
  files, diagnostics, definition, references, rename, hover, completion and
  code actions.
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
- `scripts/validate_units.py` is a persistent plainbox worker (JSON lines on
  stdin/stdout, client in `validator.ts`). It loads every provider of the
  index (`WorkspaceIndex.managePys()`, never a `manage.py` glob: build and
  snap copies give duplicate ids), swaps in unsaved buffers and runs
  `unit.check(live=True)`. `validation.ts` maps issues to fields by name
  (YAML origins only point at the unit) and drops plainbox errors that the
  extension already reports. `dump_units.py` shares its `load_provider`.

## Commands

```bash
npm ci
npm run lint   # type-check
npm test       # compile, then run node:test suites in out/test
# Repository and parity tests use the Checkbox checkout in $CHECKBOX_REPO
# (default ../checkbox)
CHECKBOX_PYTHON=../checkbox/checkbox-ng/venv/bin/python REQUIRE_PARITY=1 npm test
```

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
