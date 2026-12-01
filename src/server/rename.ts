/**
 * Rename a unit id and every exact reference to it in the workspace.
 * Templates, template instances, generated ids and regex patterns (other
 * than ids written as they are) are not supported.
 */

import { Definition, FileEntry, WorkspaceIndex } from "./index";
import { namespaceOf } from "./namespace";
import { isTemplate, Reference, SUSPEND_FLAGS } from "./references";
import { refersTo, resolve } from "./resolve";
import { Span } from "./usages";

export interface RenameTarget {
  definition: Definition;
  /** Span under the cursor (the id or the reference). */
  span: Span;
}

export interface TextEdit extends Span {
  newText: string;
}

/** Resource expressions name resources with Python identifiers. */
const RESOURCE_FIELDS = new Set(["requires", "template-filter"]);
const IDENTIFIER = /^[A-Za-z_]\w*$/;

/** The renameable unit at `offset`, or why there is none. */
export function renameTargetAt(index: WorkspaceIndex, entry: FileEntry, offset: number): RenameTarget | string {
  const at = (r: { start: number; end: number }) => r.start <= offset && offset <= r.end;
  const units = entry.units.filter(at);
  const refs = units.flatMap((u) => u.references.filter(at));
  let definitions: Definition[] = [];
  let span: Span | undefined;
  if (refs.length > 0) {
    const resolved = refs.map((r) => resolve(index, r));
    definitions = resolved.flatMap((r) => r.definitions);
    if (refs.some((r) => r.pattern && !definitions.some((d) => isLiteral(r, d)))) {
      return "Regular expression patterns can't be renamed";
    }
    if (resolved.some((r) => r.templates.length > 0)) {
      return "Templates can't be renamed yet";
    }
    span = { file: entry.file, start: refs[0].start, end: refs[0].end };
  } else {
    for (const unit of units) {
      const onId = at({ start: unit.idStart, end: unit.idEnd });
      if (onId && isTemplate(unit.kind)) {
        return "Templates can't be renamed yet";
      }
      if (onId && unit.id) {
        definitions = index.definitions(unit.id).filter((d) => d.unit === unit);
        span = { file: entry.file, start: unit.idStart, end: unit.idEnd };
      } else if (unit.generated.some(at)) {
        return "Generated ids can't be renamed: rename the job that defines them";
      }
    }
  }
  const ids = new Set(definitions.map((d) => d.id));
  if (!span || ids.size === 0) {
    return "Nothing to rename here";
  }
  if (ids.size > 1) {
    return "The reference names several units";
  }
  const definition = definitions[0];
  const unit = definition.unit;
  if (definition.id !== unit.id || definition.start !== unit.idStart) {
    return "Generated ids can't be renamed: rename the job that defines them";
  }
  const text = index.files.get(definition.file)?.text ?? "";
  if (!unit.partialId || unit.partialId.includes("::") || idOffset(text, definition, unit.partialId) === undefined) {
    // Template instances share the template's text, so their id is not written
    return "Template instances can't be renamed yet";
  }
  return { definition, span };
}

/** Edits that rename `definition` to `newName`, or why it can't be. */
export function renameEdits(index: WorkspaceIndex, definition: Definition, newName: string): TextEdit[] | string {
  const unit = definition.unit;
  const oldPartial = unit.partialId!;
  const namespace = namespaceOf(definition.id)!;
  let newPartial = newName.trim();
  if (newPartial.startsWith(`${namespace}::`)) {
    newPartial = newPartial.slice(namespace.length + 2);
  }
  if (!newPartial || /\s/.test(newPartial) || newPartial.includes("::")) {
    return `'${newName}' is not a valid unit id`;
  }
  if (newPartial === oldPartial) {
    return [];
  }
  const renames: [string, string][] = [[oldPartial, newPartial]];
  for (const [, prefix] of SUSPEND_FLAGS) {
    if (unit.generated.some((g) => g.id === `${namespace}::${prefix}-${oldPartial}`)) {
      renames.push([`${prefix}-${oldPartial}`, `${prefix}-${newPartial}`]);
    }
  }
  for (const [, to] of renames) {
    if (index.definitions(`${namespace}::${to}`).length > 0) {
      return `A unit with id '${namespace}::${to}' already exists`;
    }
  }

  const edits = new Map<string, TextEdit>();
  const add = (file: string, start: number, end: number, from: string, to: string): boolean => {
    const text = index.files.get(file)?.text ?? "";
    const offset = idOffset(text, { start, end }, from);
    if (offset === undefined) {
      return false;
    }
    edits.set(`${file}:${offset}`, {
      file,
      start: offset,
      end: offset + from.length,
      newText: to,
    });
    return true;
  };
  for (const d of index.definitions(definition.id)) {
    add(d.file, d.start, d.end, oldPartial, newPartial);
  }
  for (const [from, to] of renames) {
    const target = `${namespace}::${from}`;
    for (const entry of index.files.values()) {
      for (const u of entry.units) {
        for (const ref of u.references) {
          const exact = ref.pattern ? index.definitions(target).some((d) => isLiteral(ref, d)) : ref.target === target;
          // Import aliases keep their name; only the imported id changes
          if (exact && add(entry.file, ref.start, ref.end, from, to)) {
            if (RESOURCE_FIELDS.has(ref.field) && !IDENTIFIER.test(to)) {
              return `'${to}' can't be used in ${ref.field}: resource names must be Python identifiers`;
            }
          }
        }
      }
    }
  }
  if (unit.kind === "manifest entry" && unit.resourceKey === oldPartial && !hasResourceKeyField(index, definition)) {
    if (!IDENTIFIER.test(newPartial)) {
      return `'${newPartial}' can't be used as a manifest key: it must be a Python identifier`;
    }
    for (const entry of index.files.values()) {
      for (const u of entry.units) {
        for (const ref of u.manifestRefs) {
          if (ref.key === oldPartial) {
            add(entry.file, ref.start, ref.end, oldPartial, newPartial);
          }
        }
      }
    }
  }
  return [...edits.values()];
}

/**
 * Whether a pattern reference is written as the id itself: ids with regex
 * metacharacters (such as "." in a namespace) are patterns in test plans.
 */
function isLiteral(ref: Reference, definition: Definition): boolean {
  const { id } = definition;
  const partial = id.slice(id.indexOf("::") + 2);
  return (ref.text === id || ref.text === partial) && refersTo(ref, { definitions: [definition], templates: [] });
}

/**
 * Offset of `id` in the span when the span is written as `id` or `ns::id`,
 * optionally quoted.
 */
function idOffset(text: string, span: { start: number; end: number }, id: string): number | undefined {
  const written = text.slice(span.start, span.end);
  const quote = /^["']/.test(written) && written.endsWith(written[0]) ? written[0] : "";
  const inner = quote ? written.slice(1, -1) : written;
  if (inner === id || (inner.endsWith(`::${id}`) && !inner.slice(0, -id.length - 2).includes("::"))) {
    return span.end - quote.length - id.length;
  }
  return undefined;
}

function hasResourceKeyField(index: WorkspaceIndex, definition: Definition): boolean {
  const text = index.files.get(definition.file)?.text ?? "";
  return /^\s*resource-key\s*:/m.test(text.slice(definition.unit.start, definition.unit.end));
}
