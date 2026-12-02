import type { Field, Item } from "../model";
import { builtinValues, customValue, isEmpty, isoDate, resolveIteration } from "./values";

/**
 * A pragmatic implementation of GitHub Projects' view filter syntax.
 * Supported: key:value, key:a,b (OR), -key:value (NOT), quoted values, * wildcards,
 * is:open|closed|merged|draft|issue|pr|archived, no:field, has:field, assignee:@me,
 * label:, repo:, milestone:, title:, any custom field by name,
 * number/date comparisons (>, >=, <, <=, a..b), @today[+-Nd|w|m|y],
 * iteration @current/@next/@previous with comparisons, and free-text title search.
 * Unknown qualifiers are ignored and reported so the UI can say so.
 */

export interface FilterContext {
  fields: Field[];
  viewer: string;
  today: string; // YYYY-MM-DD
}

interface Term {
  negate: boolean;
  key?: string;
  values: string[];
  raw: string;
}

export interface CompiledFilter {
  test: (item: Item) => boolean;
  unsupported: string[];
  includesArchived: boolean;
}

export function tokenize(input: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of input) {
    // Only double quotes group words, as on GitHub. An apostrophe is an ordinary character ("don't").
    if (ch === '"') {
      quoted = !quoted;
    } else if (quoted) {
      cur += ch;
    } else if (/\s/.test(ch)) {
      if (cur) out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function parseTerm(token: string): Term {
  let t = token;
  let negate = false;
  if (t.startsWith("-") && t.length > 1) {
    negate = true;
    t = t.slice(1);
  }
  const colon = t.indexOf(":");
  if (colon > 0) {
    return { negate, key: t.slice(0, colon).toLowerCase(), values: splitValues(t.slice(colon + 1)), raw: token };
  }
  return { negate, values: [t], raw: token };
}

function splitValues(s: string): string[] {
  return s.split(",").map((v) => v.trim()).filter((v) => v.length > 0);
}

export const normName = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");

/** Singular spellings GitHub accepts in no:/has: for the built-in fields. */
const FIELD_ALIASES: Record<string, string> = {
  assignee: "assignees",
  label: "labels",
  repo: "repository",
  reviewer: "reviewers",
};

const IS_QUALIFIERS = new Set(["open", "closed", "merged", "draft", "issue", "pr", "archived"]);

function wildcard(pattern: string): (s: string) => boolean {
  const p = pattern.toLowerCase();
  if (!p.includes("*")) return (s) => s.toLowerCase() === p;
  const re = new RegExp("^" + p.split("*").map(escapeRe).join(".*") + "$", "i");
  return (s) => re.test(s);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type Cmp = { op: ">" | ">=" | "<" | "<=" | "="; v: string } | { op: ".."; lo: string; hi: string };

function parseCmp(value: string): Cmp {
  const range = /^(.+)\.\.(.+)$/.exec(value);
  if (range) return { op: "..", lo: range[1], hi: range[2] };
  const m = /^(>=|<=|>|<)(.+)$/.exec(value);
  if (m) return { op: m[1] as ">" | ">=" | "<" | "<=", v: m[2] };
  return { op: "=", v: value };
}

function cmp<T>(actual: T, c: Cmp, resolve: (s: string) => T | undefined, compare: (a: T, b: T) => number): boolean {
  if (c.op === "..") {
    const lo = c.lo === "*" ? undefined : resolve(c.lo);
    const hi = c.hi === "*" ? undefined : resolve(c.hi);
    if ((c.lo !== "*" && lo === undefined) || (c.hi !== "*" && hi === undefined)) return false;
    return (lo === undefined || compare(actual, lo) >= 0) && (hi === undefined || compare(actual, hi) <= 0);
  }
  const target = resolve(c.v);
  if (target === undefined) return false;
  const d = compare(actual, target);
  switch (c.op) {
    case ">":
      return d > 0;
    case ">=":
      return d >= 0;
    case "<":
      return d < 0;
    case "<=":
      return d <= 0;
    default:
      return d === 0;
  }
}

export function resolveDate(token: string, today: string): string | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/.test(token)) return token;
  const m = /^@today(?:([+-])(\d+)([dwmy])?)?$/i.exec(token);
  if (!m) return undefined;
  const d = new Date(today + "T00:00:00Z");
  if (m[1]) {
    const n = Number(m[2]) * (m[1] === "-" ? -1 : 1);
    const unit = (m[3] ?? "d").toLowerCase();
    if (unit === "d") d.setUTCDate(d.getUTCDate() + n);
    if (unit === "w") d.setUTCDate(d.getUTCDate() + 7 * n);
    if (unit === "m") d.setUTCMonth(d.getUTCMonth() + n);
    if (unit === "y") d.setUTCFullYear(d.getUTCFullYear() + n);
  }
  return isoDate(d);
}

const strCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function compileFilter(filter: string, ctx: FilterContext): CompiledFilter {
  const terms = tokenize(filter).map(parseTerm);
  const unsupported: string[] = [];
  const fieldByName = new Map<string, Field>();
  for (const f of ctx.fields) fieldByName.set(normName(f.name), f);

  const preds: ((item: Item) => boolean)[] = [];
  let includesArchived = false;

  for (const term of terms) {
    // "status:" with nothing after it is a term still being typed, not an error.
    if (term.key && term.values.length === 0) continue;
    const p = compileTerm(term);
    if (!p) {
      unsupported.push(term.raw);
      continue;
    }
    preds.push(term.negate ? (i) => !p(i) : p);
  }

  function compileTerm(term: Term): ((item: Item) => boolean) | null {
    if (!term.key) {
      const needle = term.values[0].toLowerCase();
      return (i) => i.title.toLowerCase().includes(needle);
    }
    const vals = term.values;
    switch (term.key) {
      case "is": {
        const qs = vals.map((v) => v.toLowerCase());
        if (qs.some((q) => !IS_QUALIFIERS.has(q))) return null;
        if (qs.includes("archived") && !term.negate) includesArchived = true;
        return (i) => qs.some((q) => isQualifier(i, q));
      }
      case "no":
      case "has": {
        const fields = vals.map((v) => lookupField(v));
        if (fields.some((f) => !f)) return null;
        const wantEmpty = term.key === "no";
        return (i) => fields.some((f) => isEmpty(i, f!) === wantEmpty);
      }
      case "assignee":
      case "assignees": {
        const ms = vals.map((v) => wildcard(v === "@me" ? ctx.viewer : v));
        return (i) => i.assignees.some((a) => ms.some((m) => m(a)));
      }
      case "label":
      case "labels": {
        const ms = vals.map(wildcard);
        return (i) => i.labels.some((l) => ms.some((m) => m(l)));
      }
      case "repo":
      case "repository": {
        const ms = vals.map(wildcard);
        return (i) => {
          const r = i.repository ?? "";
          const short = r.split("/")[1] ?? r;
          return ms.some((m) => m(r) || m(short));
        };
      }
      case "milestone": {
        const ms = vals.map(wildcard);
        return (i) => !!i.milestone && ms.some((m) => m(i.milestone!));
      }
      case "title": {
        const needles = vals.map((v) => v.toLowerCase());
        return (i) => needles.some((n) => i.title.toLowerCase().includes(n));
      }
    }
    const field = lookupField(term.key);
    if (!field) return null;
    return (i) => vals.some((v) => matchField(i, field, v));
  }

  function lookupField(name: string): Field | undefined {
    const key = normName(name);
    return fieldByName.get(key) ?? fieldByName.get(FIELD_ALIASES[key] ?? "");
  }

  function matchField(item: Item, field: Field, value: string): boolean {
    const builtin = builtinValues(item, field);
    if (builtin) return builtin.some(wildcard(value));
    const v = customValue(item, field);
    if (!v) return false;
    const c = parseCmp(value);
    switch (v.kind) {
      case "number":
        return cmp(v.number, c, (s) => (isNaN(Number(s)) ? undefined : Number(s)), (a, b) => a - b);
      case "date":
        return cmp(v.date, c, (s) => resolveDate(s, ctx.today), strCompare);
      case "iteration": {
        if (c.op === "=" && !c.v.startsWith("@")) return wildcard(c.v)(v.title);
        return cmp(v.startDate, c, (s) => resolveIteration(field, s, ctx.today)?.startDate, strCompare);
      }
      case "singleSelect":
        return wildcard(value)(v.name);
      case "text":
        return value.includes("*") ? wildcard(value)(v.text) : v.text.toLowerCase().includes(value.toLowerCase());
    }
  }

  return {
    unsupported,
    includesArchived,
    test: (item) => (includesArchived || !item.archived) && preds.every((p) => p(item)),
  };
}

function isQualifier(item: Item, q: string): boolean {
  switch (q) {
    case "open":
      return item.state === "OPEN" || item.type === "DRAFT_ISSUE";
    case "closed":
      return item.state === "CLOSED" || item.state === "MERGED";
    case "merged":
      return item.state === "MERGED";
    case "draft":
      return item.type === "DRAFT_ISSUE";
    case "issue":
      return item.type === "ISSUE";
    case "pr":
      return item.type === "PULL_REQUEST";
    case "archived":
      return item.archived;
    default:
      return false;
  }
}
