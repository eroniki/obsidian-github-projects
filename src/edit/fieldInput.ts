import type { FieldValueInput } from "../github/client";
import type { Field, FieldValue, Item, Project } from "../model";

/** Field types whose values can be written through the Projects API. */
export const EDITABLE_TYPES = new Set(["SINGLE_SELECT", "ITERATION", "TEXT", "NUMBER", "DATE"]);

export function isEditable(field: Field): boolean {
  return EDITABLE_TYPES.has(field.dataType);
}

/** Titles can be edited for drafts, issues and PRs (not for items you can't see). */
export function canEditTitle(item: Item): boolean {
  return !!item.contentId && item.type !== "REDACTED";
}

export function editableFields(project: Project): Field[] {
  return project.fields.filter(isEditable);
}

export type ParsedInput =
  | { ok: true; local: FieldValue | undefined; remote: FieldValueInput | null }
  | { ok: false; error: string };

/**
 * Turn what the user picked or typed into both the local value and GitHub's mutation input.
 * `raw` is an option id for single selects, an iteration id for iterations, and text otherwise.
 * An empty string clears the field (remote: null).
 */
export function parseFieldInput(field: Field, raw: string): ParsedInput {
  const value = raw.trim();
  if (value === "") return { ok: true, local: undefined, remote: null };
  switch (field.dataType) {
    case "SINGLE_SELECT": {
      const option = field.options?.find((o) => o.id === value);
      if (!option) return { ok: false, error: `"${value}" is not an option of ${field.name}` };
      return {
        ok: true,
        local: { kind: "singleSelect", optionId: option.id, name: option.name },
        remote: { singleSelectOptionId: option.id },
      };
    }
    case "ITERATION": {
      const it = field.iterations?.find((i) => i.id === value);
      if (!it) return { ok: false, error: `"${value}" is not an iteration of ${field.name}` };
      return {
        ok: true,
        local: { kind: "iteration", iterationId: it.id, title: it.title, startDate: it.startDate, duration: it.duration },
        remote: { iterationId: it.id },
      };
    }
    case "NUMBER": {
      const n = Number(value);
      if (!Number.isFinite(n)) return { ok: false, error: `${field.name} needs a number` };
      return { ok: true, local: { kind: "number", number: n }, remote: { number: n } };
    }
    case "DATE": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || isNaN(Date.parse(value))) {
        return { ok: false, error: `${field.name} needs a date like 2026-12-31` };
      }
      return { ok: true, local: { kind: "date", date: value }, remote: { date: value } };
    }
    case "TEXT":
      return { ok: true, local: { kind: "text", text: value }, remote: { text: value } };
    default:
      return { ok: false, error: `${field.name} can't be edited from Obsidian yet` };
  }
}

/** The raw input that puts an item into a board column or table group (see groupItems keys). */
export function rawForGroupKey(field: Field, key: string): string | null {
  if (!isEditable(field)) return null;
  if (key === "__none__") return "";
  if (key === "__all__") return null;
  return key; // option id, iteration id, or the display value for text/number/date groups
}

/** The current raw input for a field, for pre-filling editors. */
export function currentRaw(item: Item, field: Field): string {
  const v = item.values[field.id];
  if (!v) return "";
  switch (v.kind) {
    case "singleSelect":
      return v.optionId;
    case "iteration":
      return v.iterationId;
    case "number":
      return String(v.number);
    case "date":
      return v.date;
    case "text":
      return v.text;
  }
}

/** URLs of issues or PRs, which are added as existing items instead of new drafts. */
export function isContentUrl(s: string): boolean {
  return /^https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(issues|pull)\/\d+\/?(?:[?#].*)?$/i.test(s.trim());
}
