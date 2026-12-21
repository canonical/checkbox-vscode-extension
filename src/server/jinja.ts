/**
 * Jinja2 in units is not allowed (docs/how-to/migrate-away-jinja2.rst in
 * Checkbox). plainbox renders the fields of any unit with
 * `template-engine: jinja2` (Unit._get_record_value_leaf).
 */

import { RawUnit } from "./model";
import type { Problem } from "./references";

/** An error on `template-engine: jinja2`, if the unit sets it. */
export function jinjaProblems(unit: RawUnit): Problem[] {
  const engine = unit.fields.get("template-engine");
  const line = engine?.value.kind === "string" ? engine.value.lines.find((l) => l.text.trim()) : undefined;
  if (!engine || !line || line.text.trim() !== "jinja2") {
    return [];
  }
  return [
    {
      message:
        "Do not use template-engine: jinja2: use {name} placeholders, shell conditionals in command " +
        "and boolean requires instead (see docs/how-to/migrate-away-jinja2.rst)",
      start: engine.keyStart,
      end: line.offset + line.text.trimEnd().length,
      severity: "error",
    },
  ];
}
