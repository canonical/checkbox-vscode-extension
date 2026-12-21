# VS Code autocomplete for checkbox unit files

This is a vibe coded lsp and vscode extension specifically made to make working with checkbox unit files easier. 
It provides autocomplete and "go to definition" functionalities like you would expect from regular language servers.

> [!CAUTION]
> Again, this is vibe coded for personal use. Install at your own risk.

## Installation

1. Clone the repo
2. Build the extension 
    ```bash
    npm ci
    npm run compile
    npx vsce package --skip-license --allow-missing-repository
    code --install-extension vscode-checkbox-0.1.0.vsix
    ```
3. Restart the vscode extension host

# The Rest of the .md is for claude to read. humans you can skip the rest.

# Checkbox Units for VS Code

A VS Code extension with a language server for Checkbox unit files: PXU
(`*.pxu`) and YAML (`units/**/*.yaml`). The extension provides:

- **Go to definition** on unit references. Supported fields are `depends`,
  `after`, `before`, `salvages`, `requires`, `imports`, `category_id`,
  `template-resource`, `template-imports`, `template-filter`, `include`,
  `exclude`, `mandatory_include`, `bootstrap_include`, `setup_include`,
  `nested_part` and `category-overrides`. For a regular expression, go to
  definition lists every unit that the pattern matches.
- **Go to definition** on a manifest attribute in `requires` or
  `template-filter`, such as `has_bt_adapter` in
  `manifest.has_bt_adapter == 'True'`. It lists the `manifest entry` units
  whose `resource-key` (by default, the partial id) matches, in any provider.
  This works when `manifest` resolves to `com.canonical.plainbox::manifest`,
  usually through `imports`. Attributes with template placeholders, such as
  `need_{type}_test`, list every entry they can match.
- **Go to definition** on the namespace in an `imports` line, such as
  `com.canonical.plainbox` in `from com.canonical.plainbox import manifest`.
  It lists the `namespace` or `name` argument in the `manage.py` of every
  provider with that namespace. For the built-in plainbox providers, it lists
  their definitions in `plainbox/impl/providers/special.py`.
- **Completion** in test plan units: job and template ids in `include`,
  automated job ids (shell, resource or attachment) in `bootstrap_include`,
  test plan ids in `nested_part`, and in `exclude` only the jobs and template
  ids that the plan selects through `include`, directly or through its
  `nested_part` plans (like plainbox, `exclude` does not apply to
  `mandatory_include` or `bootstrap_include`). Ids in the test plan's own
  namespace are suggested as partial ids; type `namespace::` to get qualified
  ids. In `include` and `exclude`, only the pattern is completed, not the
  `field=value` overrides.
  In YAML files, VS Code does not show suggestions automatically inside
  strings, which includes plain YAML values. Press Ctrl+Space, or set
  `"[yaml]": {"editor.quickSuggestions": {"strings": "on"}}`.
- **Completion** in `template-resource` of `template` units: the aliases
  from `template-imports`, then resource job ids (partial ids in the
  template's namespace; type `namespace::` to get qualified ids).
- **Completion** of resource names in `requires` and `template-filter`
  (each line or YAML list item), mirroring how plainbox resolves them:
  - the aliases from `imports` (`template-imports` for `template-filter`),
    such as `manifest`;
  - resource jobs of the unit's namespace by partial id (for
    `template-filter`, the namespace of `template-resource`); jobs from other
    namespaces must be imported first.
- **Resource keys** (`res.key` in `requires` and `template-filter`, and
  `{key}` or `{{ key }}` placeholders in templates):
  - **Completion** after `res.` or `{`: the keys the resource job prints,
    then keys other units use (only when the printed keys are partly known).
  - **Hover**: the resource, where the key is printed and how often it is
    used.
  - **Go to definition**: the `echo` or `print` that writes the key, in the
    job command or in a provider `bin/` script. This includes placeholders
    in a template `id`, such as `{product_slug}` in
    `audio/{index}_playback_hdmi_{product_slug}`.
  - **Warning**: a key the resource never prints, for example
    `uname.relase`. It is only reported when every key the resource prints
    is known.

  Keys are found without running anything. The job command is read like
  shell: `echo`, `printf` and `cat` heredocs, ignoring output that is
  redirected or piped. Commands that are provider `bin/` scripts are
  followed: shell scripts are read the same way, and Python scripts are read
  with `scripts/resource_keys.py`, which inspects `print()` calls with
  Python's `ast` module (see the `checkbox.pythonPath` setting). When a
  script prints every item of a dict (`for k in record.keys():
  print(f"{k}: ...")`), the literal keys assigned to it
  (`record["index"] = ...`) are listed. Anything
  else, such as a system command or a key built at runtime, makes the key
  list partly known. The `manifest` resource uses the manifest entry keys.
- **Find all references** (Shift+F12, or Shift+Alt+F12 for the side panel) on
  a unit `id` or on a reference. It lists every field that references the unit
  in any provider: test plan includes (also through matching regular
  expressions), `nested_part`, `depends`, `requires` and so on. For a
  template, it lists references to its `template-id` and to its instances.
  On a manifest entry `id` or on `manifest.<key>` in a `requires`, it lists
  every `manifest.<key>` that uses the same resource key, including keys with
  template placeholders such as `manifest.has_{name}`.
- **Rename symbol** (F2) on a unit `id` or on a reference to it. It renames
  the id and every reference to it in all providers, and keeps each
  reference's form: `ns::old` becomes `ns::new` and a partial `old` becomes
  `new`. It also renames:
  - the `imports` statements that name the unit (their `as` aliases do not
    change);
  - test plan entries written as the id itself, even when the id contains
    regular expression characters such as `.`;
  - explicit references to the `after-suspend-` jobs that the unit's
    `also-after-suspend` flags generate;
  - `manifest.<key>` uses of a manifest entry without a `resource-key`.

  Templates, template instances, generated ids (siblings, `after-suspend-`)
  and regular expressions such as `after-suspend-.*` are not renamed. A
  rename is rejected when the new id already exists, or when a `requires`
  expression uses the unit and the new id is not a Python identifier.
- **Hover** on a unit reference to show the id and `summary` of the unit it
  points to. For a regular expression, the hover lists up to 10 matching
  units.
- **Reference diagnostics** while you type:
  - **Error**: a unit id that does not exist, a namespace that no provider in
    the workspace defines, or a reference to the wrong kind of unit. Examples
    of the wrong kind are a `requires` reference to a job that is not a
    resource job, a `category_id` that is not a category, and a
    `setup_include` or `bootstrap_include` entry that is not automated.
  - **Error**: a syntax error that hides references, such as a malformed
    `imports` line or include line, or an invalid regular expression.
  - **Error**: a `requires` or `template-filter` line that plainbox rejects:
    - a Python syntax error, such as an unterminated string or `=` instead
      of `==`;
    - code that plainbox does not allow: unary `not` (use `not in`, `!=` or
      `is not`), arithmetic and bitwise operators including unary `-`,
      subscripts, calls to functions other than `len`, `bool`, `int` and
      `float`, conditional expressions, sets, dicts, comprehensions,
      f-strings, lambdas and `:=`;
    - a line that references no resource, such as `1 == 1`, or
      `int(cpuinfo.count) > 1` (plainbox ignores the arguments of calls);
    - a line without parentheses that plainbox cannot evaluate: it splits
      the line at the last ` or ` (else ` and `), even inside a string such
      as `package.name == 'a or b'`.

    Template `requires` are checked as rendered: placeholders are treated
    as names. Expressions that crash plainbox, such as method calls, are
    not reported.
  - **Warning**: an include pattern that matches no unit.
- **Jinja2 diagnostics** (error): `template-engine: jinja2` on any unit.
  Checkbox no longer accepts Jinja2 in new or modified units; the message
  points to `docs/how-to/migrate-away-jinja2.rst`. Jinja2 syntax inside the
  fields (`{{ ... }}`, `{% ... %}`) is not reported separately.
- **Environment diagnostics** (warning): a variable that a job's `command`
  expands (`$NAME` or `${NAME...}`) but that is not listed in `environ`.
  This is a convention only: plainbox passes every variable of the config
  `[environment]` section (launcher, `checkbox.conf`, `checkbox.configure`)
  to every job, whether or not the job declares it. The scan skips
  single-quoted strings, escaped `$`, comments and quoted heredocs. It also
  skips variables that the command assigns (`NAME=`, `for`, `read`,
  `local`, `export`, ...), shell and sudo variables (`HOME`, `SUDO_USER`,
  ...), and variables that Checkbox sets (`PLAINBOX_SESSION_SHARE`, `SNAP*`,
  ...).
- **Quick fix** (Ctrl+.) on an environment warning: declare the variable in
  `environ`, or declare every undeclared variable of the job at once. The
  name is appended in the existing style (space or comma separated, YAML
  flow or block list). Without `environ`, the field is added before
  `command`.
- **`manage.py validate` diagnostics** while you type: plainbox checks every
  unit of the open files (`unit.check`, as `manage.py validate` does) with
  all workspace providers loaded together, so references to sibling
  providers resolve. Severities map as error → Error, warning → Warning and
  advice → Information; the diagnostic source is `manage.py validate` and
  its code is the plainbox problem (`wrong`, `missing`, `deprecated`, ...).
  Field issues are shown on the field's line, others on the reported line;
  a file that plainbox cannot load gets one `syntax_error`. plainbox errors
  that the extension already reports on the same field (for example an
  unknown unit in `depends`) are dropped. This needs a
  `checkbox.pythonPath` that can import checkbox-ng (plainbox); otherwise
  these diagnostics are disabled and a warning is logged. The checker
  (`scripts/validate_units.py`) is a long-running process: the first check
  loads every provider (about a second), later checks only reload the
  edited files.

The extension indexes every provider in the workspace. A provider is a
directory with a `manage.py`, and its units are the files under `units/` or
`jobs/`.

The extension knows about implicit ids:

- `siblings` entries;
- ids generated by the `also-after-suspend` and `also-after-suspend-manual`
  flags;
- `template-id` values.

An id that matches a template `id` (for example `foo_{name}`) counts as
resolved, because template instances only exist at runtime. Template fields
with `{placeholders}` or Jinja2 syntax are not checked.

Parametric templates (`unit: parametric template`) are expanded statically,
like plainbox does: each `parameters` record defines a job, and its rendered
fields are checked. Diagnostics, go to definition and hover for an instance
point at the matching line of the template.

## Build and run

```bash
npm ci
npm run compile
```

To try it, open this directory in VS Code and press F5 (**Run extension**).
This opens a new window on `../checkbox`, the Checkbox checkout next to this
one.

To install it, build a `.vsix` file with `npm run package` and run
`code --install-extension vscode-checkbox-*.vsix`. Then open a Checkbox
checkout in VS Code.

## Settings

- `checkbox.additionalProviderPaths` lists more directories to scan for
  providers. Use it when the workspace does not contain a provider that
  another provider references. For example, units from the
  `com.canonical.plainbox` namespace live in a checkbox-ng checkout.
- `checkbox.pythonPath` is the Python 3 interpreter that reads the keys
  printed by Python resource scripts. By default it is
  `.venv/bin/python3` in the workspace folder, the venv that `just setup`
  creates in a Checkbox checkout, and otherwise `python3` on `PATH`. The
  scripts are parsed, never run, and only the standard library is needed.
  Without Python, keys printed by Python scripts are unknown. When this
  interpreter can import plainbox (for example a venv with checkbox-ng
  installed), it also runs the `manage.py validate` diagnostics.

## Tests

```bash
npm run lint
npm test
```

Some tests run against a Checkbox checkout. By default they use
`../checkbox`; set `CHECKBOX_REPO` to use another path. These tests are:

- `test/repo.test.ts`, which checks that no false errors are reported on the
  providers in the checkout.
- `test/parity.test.ts`, which compares the TypeScript parsing with plainbox
  itself. It uses `scripts/dump_units.py`, which loads every provider in the
  checkout through checkbox-ng and dumps unit ids and references. Set
  `CHECKBOX_PYTHON` to a Python interpreter that can import plainbox, for
  example `../checkbox/.venv/bin/python3` (created by `just setup` in the
  checkout).

```bash
CHECKBOX_PYTHON=../checkbox/.venv/bin/python3 REQUIRE_PARITY=1 npm test
```

Without a checkout or an interpreter these tests are skipped, unless
`REQUIRE_PARITY=1` is set. CI sets it, tests against the `main` branch of
canonical/checkbox, and also runs daily so that upstream parser changes that
break parity are caught.

## Limitations

- Without plainbox, the extension checks references only. With it, other
  fields are checked by plainbox; unknown field names are not reported
  (plainbox does not report them either). Advice, such as a missing
  `template-summary`, cannot be hidden yet.
- Diagnostics are published only for open files.
- Matching ids to templates is a heuristic. It prefers missing an error over
  reporting a false one.
