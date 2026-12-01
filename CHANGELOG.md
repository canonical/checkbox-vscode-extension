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
- Warning and quick fix for environment variables missing from `environ`.
- Resource keys (`res.key`, template placeholders): completion, hover, go to
  definition and a warning for keys the resource never prints.
