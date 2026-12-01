/** Normalized, UI-friendly model of a GitHub Projects (v2) project. */

export type FieldDataType =
  | "TITLE"
  | "ASSIGNEES"
  | "LABELS"
  | "LINKED_PULL_REQUESTS"
  | "MILESTONE"
  | "REPOSITORY"
  | "REVIEWERS"
  | "SINGLE_SELECT"
  | "TEXT"
  | "NUMBER"
  | "DATE"
  | "ITERATION"
  | "TRACKED_BY"
  | "TRACKS"
  | "PARENT_ISSUE"
  | "SUB_ISSUES_PROGRESS"
  | "ISSUE_TYPE"
  | string;

export interface SelectOption {
  id: string;
  name: string;
  color?: string;
}

export interface Iteration {
  id: string;
  title: string;
  startDate: string; // YYYY-MM-DD
  duration: number; // days
  completed: boolean;
}

export interface Field {
  id: string;
  name: string;
  dataType: FieldDataType;
  options?: SelectOption[];
  iterations?: Iteration[];
}

export type FieldValue =
  | { kind: "text"; text: string }
  | { kind: "number"; number: number }
  | { kind: "date"; date: string }
  | { kind: "singleSelect"; optionId: string; name: string }
  | { kind: "iteration"; iterationId: string; title: string; startDate: string; duration: number };

export type ItemType = "ISSUE" | "PULL_REQUEST" | "DRAFT_ISSUE" | "REDACTED";

export interface Item {
  id: string;
  type: ItemType;
  /** Node id of the underlying issue, pull request or draft issue (used to edit titles). */
  contentId?: string;
  title: string;
  number?: number;
  url?: string;
  /** OPEN / CLOSED / MERGED for issues and PRs; undefined for drafts. */
  state?: string;
  repository?: string;
  milestone?: string;
  assignees: string[];
  labels: string[];
  archived: boolean;
  /** Custom field values keyed by field id. */
  values: Record<string, FieldValue>;
}

export type ViewLayout = "board" | "table" | "roadmap";

export interface SortSpec {
  fieldId: string;
  direction: "ASC" | "DESC";
}

export interface View {
  id: string;
  number: number;
  name: string;
  layout: ViewLayout;
  filter: string;
  /** Table groups / board swimlanes. */
  groupBy: string[];
  /** Board columns. */
  verticalGroupBy: string[];
  sortBy: SortSpec[];
  visibleFields: string[];
}

export interface Project {
  id: string;
  title: string;
  url: string;
  shortDescription?: string;
  fields: Field[];
  views: View[];
  items: Item[];
}
