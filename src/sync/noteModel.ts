import type { Field, Item, Project } from "../model";
import { canEditTitle, isEditable } from "../edit/fieldInput";
import { itemTags, mergeTags, REL_KEY, refText, relationFrontmatter, TAGS_KEY, type RefWriter } from "./graphFields";

/**
 * How a project item looks as a note's frontmatter.
 *
 * Keys are plain and lowercase so Dataview and Bases can use them directly
 * (`status`, `sprint`, `due_date`, …). Keys starting with `ghp_` are bookkeeping.
 * Only `title` and the project's editable fields are synced back to GitHub;
 * the rest are refreshed from GitHub on every sync.
 */

export const KEY = {
  id: "ghp_id",
  project: "ghp_project",
  url: "github_url",
  type: "type",
  title: "title",
  repo: "repo",
  number: "number",
  state: "state",
  assignees: "assignees",
  labels: "labels",
  milestone: "milestone",
  archived: "archived",
} as const;

const RESERVED = new Set<string>([...Object.values(KEY), ...Object.values(REL_KEY), TAGS_KEY]);

/** Managed keys that are never sent to GitHub (older snapshots still hold them). */
const RESERVED_READONLY = new Set<string>([...RESERVED].filter((k) => k !== KEY.title));

export type Frontmatter = Record<string, unknown>;

export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "field"
  );
}

/** Frontmatter key for each editable custom field, avoiding the fixed keys and each other. */
export function fieldKeys(project: Project): Map<string, Field> {
  const keys = new Map<string, Field>();
  for (const field of project.fields) {
    if (!isEditable(field)) continue;
    let key = slug(field.name);
    if (RESERVED.has(key)) key = `field_${key}`;
    let n = 2;
    const base = key;
    while (keys.has(key)) key = `${base}_${n++}`;
    keys.set(key, field);
  }
  return keys;
}

const TYPE_NAMES: Record<string, string> = {
  ISSUE: "issue",
  PULL_REQUEST: "pull_request",
  DRAFT_ISSUE: "draft",
  REDACTED: "private",
};

function plainValue(item: Item, field: Field): string | number | null {
  const v = item.values[field.id];
  if (!v) return null;
  switch (v.kind) {
    case "singleSelect":
      return v.name;
    case "iteration":
      return v.title;
    case "number":
      return v.number;
    case "date":
      return v.date;
    case "text":
      return v.text;
  }
}

export interface FrontmatterOptions {
  /** Tag prefix for field-value tags ("gh" → gh/status/done). Empty or missing: the tags property is left alone. */
  tagPrefix?: string;
  /** The note's current tags, to keep the user's own next to ours. */
  existingTags?: unknown;
  /**
   * How to write parent, sub-issue, dependency and pull request references. Missing: those
   * properties are left alone (used when only a field changed and they can't have moved).
   */
  writeRef?: RefWriter;
}

/** The managed frontmatter for an item (every key present, null when empty, so it can be filled in). */
export function frontmatterFor(project: Project, item: Item, projectUrl: string, opts: FrontmatterOptions = {}): Frontmatter {
  const fm: Frontmatter = {
    [KEY.title]: item.title,
    [KEY.type]: TYPE_NAMES[item.type] ?? item.type.toLowerCase(),
    [KEY.state]: item.state?.toLowerCase() ?? (item.type === "DRAFT_ISSUE" ? "draft" : null),
    [KEY.repo]: item.repository ?? null,
    [KEY.number]: item.number ?? null,
    [KEY.url]: item.url ?? null,
    [KEY.assignees]: [...item.assignees],
    [KEY.labels]: [...item.labels],
    [KEY.milestone]: item.milestone ?? null,
  };
  for (const [key, field] of fieldKeys(project)) fm[key] = plainValue(item, field);
  if (opts.writeRef) Object.assign(fm, relationFrontmatter(item, opts.writeRef) ?? {});
  if (opts.tagPrefix) fm[TAGS_KEY] = mergeTags(opts.existingTags, itemTags(project, item, opts.tagPrefix), opts.tagPrefix);
  fm[KEY.archived] = item.archived;
  fm[KEY.id] = item.id;
  fm[KEY.project] = projectUrl;
  return fm;
}

/** Plain "owner/repo#12" references, for when no note links are available. */
export const plainRefs: RefWriter = refText;

export type NoteChange = { kind: "title"; title: string } | { kind: "field"; field: Field; raw: string };

export interface LocalDiff {
  changes: NoteChange[];
  /** Values that couldn't be understood, e.g. a status that isn't one of the options. */
  errors: string[];
}

/**
 * What the user changed in a note since it was last synced. Only keys that differ from the
 * snapshot count, so values GitHub changed meanwhile are not pushed back.
 */
export function localChanges(project: Project, item: Item, fm: Frontmatter, snapshot: Frontmatter): LocalDiff {
  const changes: NoteChange[] = [];
  const errors: string[] = [];

  const title = fm[KEY.title];
  if (!same(title, snapshot[KEY.title]) && canEditTitle(item)) {
    if (typeof title === "string" && title.trim()) changes.push({ kind: "title", title: title.trim() });
    else errors.push("title can't be empty");
  }

  for (const [key, field] of fieldKeys(project)) {
    if (!(key in fm) || same(fm[key], snapshot[key])) continue;
    const raw = toRaw(field, fm[key]);
    if (typeof raw === "string") changes.push({ kind: "field", field, raw });
    else errors.push(`${key}: ${raw.error}`);
  }
  return { changes, errors };
}

/** Convert a frontmatter value to the editor's raw input (option id, iteration id or text). */
export function toRaw(field: Field, value: unknown): string | { error: string } {
  if (value === null || value === undefined || value === "") return "";
  if (Array.isArray(value)) {
    if (value.length === 0) return "";
    if (value.length === 1) return toRaw(field, value[0]);
    return { error: "expected a single value" };
  }
  let text: string;
  if (value instanceof Date) text = value.toISOString().slice(0, 10);
  else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") text = String(value).trim();
  else return { error: "expected a plain value" };
  switch (field.dataType) {
    case "SINGLE_SELECT": {
      const o = field.options?.find((x) => x.name.toLowerCase() === text.toLowerCase() || x.id === text);
      return o ? o.id : { error: `"${text}" is not one of ${field.options?.map((x) => x.name).join(", ")}` };
    }
    case "ITERATION": {
      const it = field.iterations?.find((x) => x.title.toLowerCase() === text.toLowerCase() || x.id === text);
      return it ? it.id : { error: `"${text}" is not an iteration of ${field.name}` };
    }
    case "NUMBER":
      return Number.isFinite(Number(text)) ? text : { error: `"${text}" is not a number` };
    case "DATE":
      return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : { error: `"${text}" is not a date like 2026-12-31` };
    default:
      return text;
  }
}

/**
 * What sync remembers about a note: only the keys that are sent back to GitHub (title and the
 * editable fields). Everything else is rewritten from GitHub anyway, and plugin data stays small.
 */
export function snapshotOf(project: Project, fm: Frontmatter): Frontmatter {
  const out: Frontmatter = { [KEY.title]: fm[KEY.title] ?? null };
  for (const key of fieldKeys(project).keys()) out[key] = fm[key] ?? null;
  return out;
}

/**
 * Whether a note may hold edits to send, judged from the snapshot alone (no project needed).
 * Writing in the note's body, or changing tags and other properties, doesn't count.
 */
export function mayHaveEdits(fm: Frontmatter, snapshot: Frontmatter | undefined): boolean {
  if (!snapshot) return false;
  return Object.keys(snapshot).some((k) => !RESERVED_READONLY.has(k) && !same(fm[k], snapshot[k]));
}

/** Whether the note's managed keys already match. Used to skip needless writes. */
export function sameFrontmatter(current: Frontmatter, wanted: Frontmatter): boolean {
  return Object.keys(wanted).every((k) => same(current[k], wanted[k]));
}

export function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v === undefined || v === "" ? null : v instanceof Date ? v.toISOString().slice(0, 10) : v);
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

const UNSAFE = /[\\/:*?"<>|#^[\]]/g;

/** A readable, unique file name for a new note: "Fix login bug.md", or "Fix login bug (app#12).md" on a clash. */
export function noteFileName(item: Item, taken: Set<string>): string {
  // No leading dots: Obsidian hides dotfiles, so the note would be made again (and fail) on every sync.
  const base =
    item.title
      .replace(UNSAFE, " ")
      .replace(/\s+/g, " ")
      .replace(/^[.\s]+/, "")
      .slice(0, 100)
      .trim() || "Untitled";
  const candidates = [base];
  if (item.repository && item.number) candidates.push(`${base} (${item.repository.split("/")[1]}#${item.number})`);
  candidates.push(`${base} (${item.id.slice(-6)})`);
  for (const c of candidates) {
    if (!taken.has(c.toLowerCase())) return `${c}.md`;
  }
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n++;
  return `${base} ${n}.md`;
}

export function noteBody(item: Item): string {
  const link = item.url ? `\n[Open on GitHub](${item.url})\n` : "";
  return `${link}\n`;
}
