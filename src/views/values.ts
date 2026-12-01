import type { Field, FieldValue, Item, Iteration } from "../model";

/** Values for built-in (non-custom) fields come from the issue/PR itself. */
export function builtinValues(item: Item, field: Field): string[] | null {
  switch (field.dataType) {
    case "TITLE":
      return [item.title];
    case "ASSIGNEES":
      return item.assignees;
    case "LABELS":
      return item.labels;
    case "REPOSITORY":
      return item.repository ? [item.repository] : [];
    case "MILESTONE":
      return item.milestone ? [item.milestone] : [];
    default:
      return null;
  }
}

export function customValue(item: Item, field: Field): FieldValue | undefined {
  return item.values[field.id];
}

/** Human-readable text for a field on an item ("" when empty). */
export function displayValue(item: Item, field: Field): string {
  const builtin = builtinValues(item, field);
  if (builtin) return builtin.join(", ");
  const v = customValue(item, field);
  if (!v) return "";
  switch (v.kind) {
    case "text":
      return v.text;
    case "number":
      return String(v.number);
    case "date":
      return v.date;
    case "singleSelect":
      return v.name;
    case "iteration":
      return v.title;
  }
}

export function isEmpty(item: Item, field: Field): boolean {
  const builtin = builtinValues(item, field);
  if (builtin) return builtin.length === 0 || builtin.every((s) => s === "");
  const v = customValue(item, field);
  return !v || (v.kind === "text" && v.text === "");
}

/** Rank used for ordering select options and iterations the way GitHub does. */
function rank(item: Item, field: Field): number | undefined {
  const v = customValue(item, field);
  if (v?.kind === "singleSelect" && field.options) return field.options.findIndex((o) => o.id === v.optionId);
  if (v?.kind === "iteration" && field.iterations) return field.iterations.findIndex((i) => i.id === v.iterationId);
  return undefined;
}

/** Compare two items by one field, ascending. Empty values always sort last. */
export function compareByField(a: Item, b: Item, field: Field): number {
  const ea = isEmpty(a, field);
  const eb = isEmpty(b, field);
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1;
  const ra = rank(a, field);
  const rb = rank(b, field);
  if (ra !== undefined && rb !== undefined) return ra - rb;
  const va = customValue(a, field);
  const vb = customValue(b, field);
  if (va?.kind === "number" && vb?.kind === "number") return va.number - vb.number;
  return displayValue(a, field).localeCompare(displayValue(b, field), undefined, { numeric: true, sensitivity: "base" });
}

const DAY = 24 * 60 * 60 * 1000;

export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The calendar day in the user's own time zone, so @today and @current don't flip at midnight UTC. */
export function localIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function iterationContains(it: Iteration, day: string): boolean {
  const start = Date.parse(it.startDate);
  const t = Date.parse(day);
  return t >= start && t < start + it.duration * DAY;
}

/** Resolve @current / @next / @previous (optionally with +N / -N offsets) to an iteration. */
export function resolveIteration(field: Field, token: string, today: string): Iteration | undefined {
  const its = field.iterations ?? [];
  const m = /^@(current|next|previous)([+-]\d+)?$/i.exec(token);
  if (!m) return its.find((i) => i.title.toLowerCase() === token.toLowerCase());
  let idx = its.findIndex((i) => iterationContains(i, today));
  if (idx === -1) {
    // Between iterations: "current" is undefined, but "next" is the first upcoming one.
    const upcoming = its.findIndex((i) => i.startDate > today);
    if (m[1].toLowerCase() === "current") return undefined;
    idx = upcoming === -1 ? its.length : upcoming;
    if (m[1].toLowerCase() === "next") idx -= 1;
  }
  const base = m[1].toLowerCase();
  let offset = base === "next" ? 1 : base === "previous" ? -1 : 0;
  if (m[2]) offset += Number(m[2]);
  return its[idx + offset];
}
