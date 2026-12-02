import type { Field, FieldValue, IssueRef, Item, ItemType, Project, Relations, View, ViewLayout } from "../model";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;

const nodes = (conn: Raw): Raw[] => (conn?.nodes ?? []).filter((n: Raw) => n != null);

export function normalizeField(raw: Raw): Field | null {
  if (!raw?.id) return null;
  const field: Field = { id: raw.id, name: raw.name, dataType: raw.dataType };
  if (Array.isArray(raw.options)) {
    field.options = raw.options.map((o: Raw) => ({ id: o.id, name: o.name, color: o.color }));
  }
  if (raw.configuration) {
    const active = (raw.configuration.iterations ?? []).map((i: Raw) => ({ ...pickIteration(i), completed: false }));
    const done = (raw.configuration.completedIterations ?? []).map((i: Raw) => ({ ...pickIteration(i), completed: true }));
    field.iterations = [...done, ...active].sort((a, b) => a.startDate.localeCompare(b.startDate));
  }
  return field;
}

function pickIteration(i: Raw) {
  return { id: i.id, title: i.title, startDate: i.startDate, duration: i.duration };
}

const LAYOUTS: Record<string, ViewLayout> = {
  BOARD_LAYOUT: "board",
  TABLE_LAYOUT: "table",
  ROADMAP_LAYOUT: "roadmap",
};

export function normalizeView(raw: Raw): View {
  const ids = (conn: Raw) => nodes(conn).map((n: Raw) => n.id).filter(Boolean);
  return {
    id: raw.id,
    number: raw.number,
    name: raw.name,
    layout: LAYOUTS[raw.layout] ?? "table",
    filter: raw.filter ?? "",
    groupBy: ids(raw.groupByFields),
    verticalGroupBy: ids(raw.verticalGroupByFields),
    sortBy: nodes(raw.sortByFields)
      .filter((s: Raw) => s.field?.id)
      .map((s: Raw) => ({ fieldId: s.field.id, direction: s.direction === "DESC" ? "DESC" : "ASC" })),
    visibleFields: ids(raw.fields),
  };
}

export function normalizeFieldValue(raw: Raw): [string, FieldValue] | null {
  const fieldId = raw?.field?.id;
  if (!fieldId) return null;
  switch (raw.__typename) {
    case "ProjectV2ItemFieldTextValue":
      return [fieldId, { kind: "text", text: raw.text ?? "" }];
    case "ProjectV2ItemFieldNumberValue":
      return raw.number == null ? null : [fieldId, { kind: "number", number: raw.number }];
    case "ProjectV2ItemFieldDateValue":
      return raw.date ? [fieldId, { kind: "date", date: raw.date.slice(0, 10) }] : null;
    case "ProjectV2ItemFieldSingleSelectValue":
      return [fieldId, { kind: "singleSelect", optionId: raw.optionId, name: raw.name }];
    case "ProjectV2ItemFieldIterationValue":
      return [
        fieldId,
        { kind: "iteration", iterationId: raw.iterationId, title: raw.title, startDate: raw.startDate, duration: raw.duration },
      ];
    default:
      return null;
  }
}

function normalizeRef(raw: Raw): IssueRef | undefined {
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

const refs = (conn: Raw): IssueRef[] => nodes(conn).map(normalizeRef).filter((r): r is IssueRef => !!r);

/** Relations, when the query asked for them (it doesn't on servers that lack these fields). */
export function normalizeRelations(c: Raw): Relations | undefined {
  const asked = ["parent", "subIssues", "blockedBy", "blocking", "closedByPullRequestsReferences", "closingIssuesReferences"];
  if (!asked.some((k) => k in c)) return undefined;
  return {
    parent: normalizeRef(c.parent),
    subIssues: refs(c.subIssues),
    blockedBy: refs(c.blockedBy),
    blocking: refs(c.blocking),
    linked: refs(c.closedByPullRequestsReferences ?? c.closingIssuesReferences),
  };
}

export function normalizeItem(raw: Raw): Item {
  const c = raw.content ?? {};
  const values: Record<string, FieldValue> = {};
  for (const fv of nodes(raw.fieldValues)) {
    const entry = normalizeFieldValue(fv);
    if (entry) values[entry[0]] = entry[1];
  }
  return {
    id: raw.id,
    type: (raw.type as ItemType) ?? "REDACTED",
    contentId: c.id ?? undefined,
    title: c.title ?? "(no access)",
    number: c.number ?? undefined,
    url: c.url ?? undefined,
    // Pull request state is aliased: IssueState and PullRequestState can't share one field name in a query.
    state: c.state ?? c.prState ?? undefined,
    repository: c.repository?.nameWithOwner ?? undefined,
    milestone: c.milestone?.title ?? undefined,
    assignees: nodes(c.assignees).map((a: Raw) => a.login),
    labels: nodes(c.labels).map((l: Raw) => l.name),
    archived: !!raw.isArchived,
    values,
    relations: normalizeRelations(c),
  };
}

export function normalizeProject(rawProject: Raw, rawItems: Raw[]): Project {
  return {
    id: rawProject.id,
    title: rawProject.title,
    url: rawProject.url,
    shortDescription: rawProject.shortDescription ?? undefined,
    fields: nodes(rawProject.fields).map(normalizeField).filter((f): f is Field => f !== null),
    views: nodes(rawProject.views).map(normalizeView).sort((a, b) => a.number - b.number),
    items: rawItems.map(normalizeItem),
  };
}
