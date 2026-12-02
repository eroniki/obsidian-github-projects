import type { Field, IssueRef, Item, Project } from "../model";
import { itemKey } from "../links/refs";

/**
 * The parts of an item note that give Obsidian's graph something to draw:
 * tags for field values (so items cluster by status, sprint, assignee…) and
 * links for parent, sub-issues, dependencies and linked pull requests.
 */

export const REL_KEY = {
  parent: "parent",
  subIssues: "sub_issues",
  blockedBy: "blocked_by",
  blocking: "blocking",
  pullRequests: "pull_requests",
  closes: "closes",
} as const;

export const TAGS_KEY = "tags";

/** Lowercase, dash-separated, and only characters Obsidian allows in a tag. */
export function tagSlug(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Clean a user-entered prefix such as "#gh/" to "gh". Empty means tags are off. */
export function normalizePrefix(prefix: string | undefined): string {
  return (prefix ?? "")
    .split("/")
    .map(tagSlug)
    .filter(Boolean)
    .join("/");
}

/** Fields whose values become tags: single selects and iterations (custom fields with a short list of values). */
export function taggableFields(project: Project): Field[] {
  return project.fields.filter((f) => f.dataType === "SINGLE_SELECT" || f.dataType === "ITERATION");
}

/** The tag for one field value, e.g. ("gh", "Status", "In progress") → "gh/status/in-progress". */
export function fieldTag(prefix: string, fieldName: string, value: string): string | undefined {
  const f = tagSlug(fieldName);
  const v = tagSlug(value);
  return prefix && f && v ? `${prefix}/${f}/${v}` : undefined;
}

const TYPE_TAG: Record<string, string> = { ISSUE: "issue", PULL_REQUEST: "pull-request", DRAFT_ISSUE: "draft" };

/** Every generated tag for an item, in a stable order. */
export function itemTags(project: Project, item: Item, prefix: string): string[] {
  if (!prefix) return [];
  const out: (string | undefined)[] = [];
  for (const field of taggableFields(project)) {
    const v = item.values[field.id];
    if (v?.kind === "singleSelect") out.push(fieldTag(prefix, field.name, v.name));
    if (v?.kind === "iteration") out.push(fieldTag(prefix, field.name, v.title));
  }
  for (const a of item.assignees) out.push(fieldTag(prefix, "assignee", a));
  for (const l of item.labels) out.push(fieldTag(prefix, "label", l));
  if (item.milestone) out.push(fieldTag(prefix, "milestone", item.milestone));
  if (TYPE_TAG[item.type]) out.push(fieldTag(prefix, "type", TYPE_TAG[item.type]));
  if (item.state) out.push(fieldTag(prefix, "state", item.state));
  return [...new Set(out.filter((t): t is string => !!t))];
}

/** Read a note's tags property, which may be a list or a comma/space separated string. */
export function readTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((t) => t !== null && t !== undefined).map(String);
  if (typeof value === "string") return value.split(/[,\s]+/).filter(Boolean);
  return [];
}

/** The user's own tags, then ours. Tags under the prefix belong to the plugin and are replaced. */
export function mergeTags(existing: unknown, generated: string[], prefix: string): string[] {
  const ours = (t: string) => {
    const bare = t.replace(/^#/, "").toLowerCase();
    return bare === prefix || bare.startsWith(prefix + "/");
  };
  const own = readTags(existing).filter((t) => !prefix || !ours(t));
  return [...own, ...generated.filter((t) => !own.includes(t))];
}

/** How a reference is written in a note: a link to its note when there is one, else "owner/repo#12". */
export type RefWriter = (ref: IssueRef) => string;

export function refText(ref: IssueRef): string {
  return itemKey(ref.repository, ref.number) ?? ref.url ?? ref.title;
}

/** Relation properties for an item. Undefined when GitHub didn't report relations (drafts, older servers). */
export function relationFrontmatter(item: Item, write: RefWriter): Record<string, unknown> | undefined {
  const r = item.relations;
  if (!r || item.type === "DRAFT_ISSUE") return undefined;
  const list = (refs: IssueRef[]) => uniqueRefs(refs).map(write);
  if (item.type === "PULL_REQUEST") return { [REL_KEY.closes]: list(r.linked) };
  return {
    [REL_KEY.parent]: r.parent ? write(r.parent) : null,
    [REL_KEY.subIssues]: list(r.subIssues),
    [REL_KEY.blockedBy]: list(r.blockedBy),
    [REL_KEY.blocking]: list(r.blocking),
    [REL_KEY.pullRequests]: list(r.linked),
  };
}

function uniqueRefs(refs: IssueRef[]): IssueRef[] {
  const seen = new Set<string>();
  return refs.filter((r) => {
    const k = refText(r);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** A wikilink to a note by its path, shown with its file name: [[Folder/Name|Name]]. */
export function wikilink(path: string): string {
  const target = path.replace(/\.md$/, "");
  const name = target.split("/").pop() ?? target;
  return target === name ? `[[${target}]]` : `[[${target}|${name}]]`;
}
