import type { Item, Project, View } from "../model";
import { applyView, boardColumnField, fieldById, groupItems, visibleFields } from "../views/layout";
import { displayValue, isEmpty } from "../views/values";
import type { CanvasBoard, CanvasCard } from "./boardCanvas";

const KIND: Record<string, string> = { ISSUE: "Issue", PULL_REQUEST: "Pull request", DRAFT_ISSUE: "Draft" };

export interface GitHubCanvasInput {
  project: Project;
  view: View;
  /** The signed-in user, for @me in the saved view filter. */
  viewer: string;
  /** Today as YYYY-MM-DD, for @today in the saved view filter. */
  today: string;
  /** Vault path of an item's note, if it has one. */
  noteFor?: (item: Item) => string | undefined;
}

/** A GitHub project view as the shared board canvas: columns from the board's column field, swimlanes from its group-by. */
export function githubCanvas(input: GitHubCanvasInput): CanvasBoard {
  const { project, view, noteFor = () => undefined } = input;
  // Only the saved view filter applies: the canvas is the view as saved, not a passing quick filter.
  const { items } = applyView(project, view, { viewer: input.viewer, today: input.today });
  const columnField = boardColumnField(project, view);
  const laneField = view.groupBy.map((id) => fieldById(project, id)).find(Boolean);
  const cardFields = visibleFields(project, view).filter(
    (f) => !["TITLE", "LABELS", "ASSIGNEES"].includes(f.dataType) && f !== columnField && f !== laneField,
  );
  const card = (item: Item): CanvasCard => {
    const repo = item.repository?.split("/")[1];
    return {
      id: item.id,
      key: item.type === "DRAFT_ISSUE" ? "Draft" : item.type === "REDACTED" ? "Private" : `${repo ?? ""} #${item.number ?? ""}`.trim(),
      title: item.title,
      url: item.url,
      state: item.state === "CLOSED" || item.state === "MERGED" ? "done" : item.type === "DRAFT_ISSUE" ? "draft" : "open",
      kind: KIND[item.type],
      labels: item.labels.map((name) => ({ name })),
      assignees: item.assignees.map((a) => `@${a}`),
      fields: cardFields.filter((f) => !isEmpty(item, f)).map((f) => ({ name: f.name, value: displayValue(item, f) })),
      note: noteFor(item),
    };
  };
  const lanes = laneField ? groupItems(items, laneField) : [{ key: "__all__", title: "", items }];
  return {
    title: `${project.title} - ${view.name}`,
    url: `${project.url}/views/${view.number}`,
    source: "GitHub",
    subtitle: [project.shortDescription, view.filter ? `Filter: ${view.filter}` : ""].filter(Boolean).join("\n") || undefined,
    lanes: lanes.map((lane) => ({
      id: lane.key,
      title: laneField ? lane.title : undefined,
      columns: groupItems(lane.items, columnField, true).map((col) => ({
        id: col.key,
        title: col.title,
        color: col.color,
        cards: col.items.map(card),
      })),
    })),
  };
}
