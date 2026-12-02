import type { Field, FieldValue, IssueRef, Item, ItemType, Iteration, Project, Relations, View, ViewLayout } from "../model";
import type { RawConnection, RawField, RawFieldValue, RawItem, RawIteration, RawProject, RawRef, RawView } from "./raw";

const nodes = <T>(conn: RawConnection<T> | null | undefined): T[] =>
  (conn?.nodes ?? []).filter((n): n is T => n != null);

export function normalizeField(raw: RawField | null | undefined): Field | null {
  if (!raw?.id) return null;
  const field: Field = { id: raw.id, name: raw.name ?? "", dataType: raw.dataType ?? "" };
  if (Array.isArray(raw.options)) {
    field.options = raw.options.map((o) => ({ id: o.id, name: o.name, color: o.color }));
  }
  if (raw.configuration) {
    const active = (raw.configuration.iterations ?? []).map((i) => pickIteration(i, false));
    const done = (raw.configuration.completedIterations ?? []).map((i) => pickIteration(i, true));
    field.iterations = [...done, ...active].sort((a, b) => a.startDate.localeCompare(b.startDate));
  }
  return field;
}

function pickIteration(i: RawIteration, completed: boolean): Iteration {
  return { id: i.id, title: i.title, startDate: i.startDate, duration: i.duration, completed };
}

const LAYOUTS: Record<string, ViewLayout> = {
  BOARD_LAYOUT: "board",
  TABLE_LAYOUT: "table",
  ROADMAP_LAYOUT: "roadmap",
};

export function normalizeView(raw: RawView): View {
  const ids = (conn: RawView["fields"]) =>
    nodes(conn)
      .map((n) => n.id)
      .filter((id): id is string => !!id);
  return {
    id: raw.id,
    number: raw.number,
    name: raw.name,
    layout: LAYOUTS[raw.layout ?? ""] ?? "table",
    filter: raw.filter ?? "",
    groupBy: ids(raw.groupByFields),
    verticalGroupBy: ids(raw.verticalGroupByFields),
    sortBy: nodes(raw.sortByFields).flatMap((s) =>
      s.field?.id ? [{ fieldId: s.field.id, direction: s.direction === "DESC" ? ("DESC" as const) : ("ASC" as const) }] : [],
    ),
    visibleFields: ids(raw.fields),
  };
}

export function normalizeFieldValue(raw: RawFieldValue | null | undefined): [string, FieldValue] | null {
  const fieldId = raw?.field?.id;
  if (!raw || !fieldId) return null;
  switch (raw.__typename) {
    case "ProjectV2ItemFieldTextValue":
      return [fieldId, { kind: "text", text: raw.text ?? "" }];
    case "ProjectV2ItemFieldNumberValue":
      return raw.number == null ? null : [fieldId, { kind: "number", number: raw.number }];
    case "ProjectV2ItemFieldDateValue":
      return raw.date ? [fieldId, { kind: "date", date: raw.date.slice(0, 10) }] : null;
    case "ProjectV2ItemFieldSingleSelectValue":
      return [fieldId, { kind: "singleSelect", optionId: raw.optionId ?? "", name: raw.name ?? "" }];
    case "ProjectV2ItemFieldIterationValue":
      return [
        fieldId,
        {
          kind: "iteration",
          iterationId: raw.iterationId ?? "",
          title: raw.title ?? "",
          startDate: raw.startDate ?? "",
          duration: raw.duration ?? 0,
        },
      ];
    default:
      return null;
  }
}

function normalizeRef(raw: RawRef | null | undefined): IssueRef | undefined {
  if (!raw?.title && !raw?.url) return undefined;
  return {
    type: raw.__typename === "PullRequest" ? "PULL_REQUEST" : "ISSUE",
    title: raw.title ?? "",
    repository: raw.repository?.nameWithOwner ?? undefined,
    number: raw.number ?? undefined,
    url: raw.url ?? undefined,
    state: raw.state ?? undefined,
  };
}

const refs = (conn: RawConnection<RawRef> | null | undefined): IssueRef[] =>
  nodes(conn)
    .map(normalizeRef)
    .filter((r): r is IssueRef => !!r);

const RELATION_KEYS = ["parent", "subIssues", "blockedBy", "blocking", "closedByPullRequestsReferences", "closingIssuesReferences"];

/** Relations, when the query asked for them (it doesn't on servers that lack these fields). */
export function normalizeRelations(c: RawItem["content"]): Relations | undefined {
  if (!c || !RELATION_KEYS.some((k) => k in c)) return undefined;
  return {
    parent: normalizeRef(c.parent),
    subIssues: refs(c.subIssues),
    blockedBy: refs(c.blockedBy),
    blocking: refs(c.blocking),
    linked: refs(c.closedByPullRequestsReferences ?? c.closingIssuesReferences),
  };
}

const ITEM_TYPES: readonly string[] = ["ISSUE", "PULL_REQUEST", "DRAFT_ISSUE", "REDACTED"] satisfies ItemType[];
const isItemType = (t: string | null | undefined): t is ItemType => !!t && ITEM_TYPES.includes(t);

export function normalizeItem(raw: RawItem): Item {
  const c = raw.content ?? {};
  const values: Record<string, FieldValue> = {};
  for (const fv of nodes(raw.fieldValues)) {
    const entry = normalizeFieldValue(fv);
    if (entry) values[entry[0]] = entry[1];
  }
  return {
    id: raw.id,
    type: isItemType(raw.type) ? raw.type : "REDACTED",
    contentId: c.id ?? undefined,
    title: c.title ?? "(no access)",
    number: c.number ?? undefined,
    url: c.url ?? undefined,
    // Pull request state is aliased: IssueState and PullRequestState can't share one field name in a query.
    state: c.state ?? c.prState ?? undefined,
    repository: c.repository?.nameWithOwner ?? undefined,
    milestone: c.milestone?.title ?? undefined,
    assignees: nodes(c.assignees).map((a) => a.login),
    labels: nodes(c.labels).map((l) => l.name),
    archived: !!raw.isArchived,
    values,
    relations: normalizeRelations(c),
  };
}

export function normalizeProject(rawProject: RawProject, rawItems: RawItem[]): Project {
  return {
    id: rawProject.id,
    title: rawProject.title,
    url: rawProject.url,
    shortDescription: rawProject.shortDescription ?? undefined,
    fields: nodes(rawProject.fields)
      .map(normalizeField)
      .filter((f): f is Field => f !== null),
    views: nodes(rawProject.views)
      .map(normalizeView)
      .sort((a, b) => a.number - b.number),
    items: rawItems.map(normalizeItem),
  };
}
