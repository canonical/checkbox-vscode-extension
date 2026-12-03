/**
 * Diagnostics from `manage.py validate` (plainbox unit checks), as reported
 * by scripts/validate_units.py, placed on the fields they are about.
 */

import { Field, ParseResult } from "./model";
import { splitLines } from "./parsers/pxu";
import { OffsetDiagnostic } from "./workspace";

/** One issue of scripts/validate_units.py. */
export interface ValidationIssue {
  /** 1-based lines of the origin: the field when known, else the unit. */
  line_start: number;
  line_end: number;
  severity: "error" | "warning" | "advice";
  kind: string;
  message: string;
  field: string | null;
}

export interface ValidationDiagnostic {
  start: number;
  end: number;
  message: string;
  severity: "error" | "warning" | "information";
  /** plainbox Problem, e.g. "wrong" or "deprecated". */
  code: string;
}

const SEVERITY = { error: "error", warning: "warning", advice: "information" } as const;

/** Offset just after the last character of a field value. */
function fieldEnd(field: Field): number {
  let end = field.keyEnd;
  const value = field.value;
  if (value.kind === "string") {
    for (const line of value.lines) {
      if (line.text.trim()) {
        end = Math.max(end, line.offset + line.text.length);
      }
    }
  } else if (value.kind === "list") {
    for (const item of value.items) {
      if (item.kind === "string") {
        end = Math.max(end, item.line.offset + item.line.text.length);
      } else if (item.kind === "map") {
        for (const entry of item.entries) {
          end = Math.max(end, entry.key.offset + entry.key.text.length);
          if (entry.valueLine) {
            end = Math.max(end, entry.valueLine.offset + entry.valueLine.text.length);
          }
        }
      }
    }
  }
  return end;
}

/**
 * Places plainbox issues in `text`. A field issue covers the first line of
 * the field (plainbox only knows the unit's position in YAML files), other
 * issues the first line they report. Errors already reported by the
 * extension itself (`existing` errors overlapping the field) are dropped.
 */
export function validationDiagnostics(
  text: string,
  parsed: ParseResult,
  issues: ValidationIssue[],
  existing: OffsetDiagnostic[],
): ValidationDiagnostic[] {
  const lines = splitLines(text);
  const lineAt = (line: number) => lines[Math.min(Math.max(line, 1), lines.length) - 1];
  const errors = existing.filter((d) => d.severity === "error");
  const result: ValidationDiagnostic[] = [];
  const seen = new Set<string>();
  for (const issue of issues) {
    const first = lineAt(issue.line_start);
    if (!first) {
      continue;
    }
    // The unit containing the reported line, and the field in it
    const lineEnd = first.offset + first.text.length;
    const unit = parsed.units.find((u) => u.start <= lineEnd && first.offset < u.end);
    const field = issue.field
      ? (unit?.fields.get(issue.field) ?? unit?.fields.get(`_${issue.field}`))
      : undefined;
    let start: number;
    let end: number;
    let extent: [number, number];
    if (field) {
      start = field.keyStart;
      const line = lines.find((l) => l.offset <= start && start <= l.offset + l.text.length);
      end = line ? line.offset + line.text.trimEnd().length : field.keyEnd;
      extent = [start, fieldEnd(field)];
    } else {
      start = first.offset + (first.text.length - first.text.trimStart().length);
      end = first.offset + first.text.trimEnd().length;
      extent = [start, end];
    }
    if (issue.severity === "error" && errors.some((d) => d.start <= extent[1] && extent[0] <= d.end)) {
      continue;
    }
    const key = `${start}:${end}:${issue.message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push({ start, end, message: issue.message, severity: SEVERITY[issue.severity], code: issue.kind });
  }
  return result;
}
