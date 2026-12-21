# Changelog

## 0.1.0

First release.

- Go to definition, hover and find all references for unit ids,
  `imports` namespaces and manifest entries.
- Diagnostics for invalid unit references.
- Rename symbol for unit ids (templates are not supported yet).
- Completion in test plan `include`, `exclude`, `bootstrap_include` and
  `nested_part`, in template `template-resource`, and of resource names in
  `requires` and `template-filter`.
- Errors for `requires` and `template-filter` lines that plainbox rejects:
  syntax errors, disallowed code (unary `not`, arithmetic, subscripts,
  calls, ...), lines without resources and lines that fail when plainbox
  splits them at `or` / `and`.
- Warning and quick fix for environment variables missing from `environ`.
- Error on `template-engine: jinja2`.
- `manage.py validate` diagnostics (plainbox unit checks) on open files,
  when `checkbox.pythonPath` can import plainbox. `checkbox.pythonPath`
  defaults to the workspace's `.venv/bin/python3` (`just setup`).
- Resource keys (`res.key`, template placeholders): completion, hover, go to
  definition and a warning for keys the resource never prints. Python
  resource scripts that print dict records (`graphics_card`) give their
  literal keys.
