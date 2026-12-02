/**
 * Shapes of the GitHub GraphQL responses the plugin reads, as the queries in ./queries ask for them.
 * Every field is optional or nullable: GitHub returns null for content the token can't see, and older
 * Enterprise Server versions leave out the relation fields. normalize.ts turns these into ../model.
 */

export interface RawConnection<T> {
  nodes?: (T | null)[] | null;
}

export interface RawFieldRef {
  id?: string;
  name?: string;
}

export interface RawIteration {
  id: string;
  title: string;
  startDate: string;
  duration: number;
}

export interface RawField extends RawFieldRef {
  dataType?: string;
  options?: { id: string; name: string; color?: string }[];
  configuration?: {
    iterations?: RawIteration[] | null;
    completedIterations?: RawIteration[] | null;
  } | null;
}

export interface RawView {
  id: string;
  number: number;
  name: string;
  layout?: string | null;
  filter?: string | null;
  groupByFields?: RawConnection<RawFieldRef> | null;
  verticalGroupByFields?: RawConnection<RawFieldRef> | null;
  sortByFields?: RawConnection<{ direction?: string | null; field?: RawFieldRef | null }> | null;
  fields?: RawConnection<RawFieldRef> | null;
}

export interface RawFieldValue {
  __typename?: string;
  field?: RawFieldRef | null;
  text?: string | null;
  number?: number | null;
  date?: string | null;
  optionId?: string;
  name?: string;
  iterationId?: string;
  title?: string;
  startDate?: string;
  duration?: number;
}

export interface RawRef {
  __typename?: string;
  id?: string;
  title?: string | null;
  number?: number | null;
  url?: string | null;
  state?: string | null;
  repository?: { nameWithOwner?: string | null } | null;
}

export interface RawContent extends RawRef {
  /** Pull request state, aliased because IssueState and PullRequestState can't share a field name. */
  prState?: string | null;
  milestone?: { title?: string | null } | null;
  assignees?: RawConnection<{ login: string }> | null;
  labels?: RawConnection<{ name: string }> | null;
  parent?: RawRef | null;
  subIssues?: RawConnection<RawRef> | null;
  blockedBy?: RawConnection<RawRef> | null;
  blocking?: RawConnection<RawRef> | null;
  closedByPullRequestsReferences?: RawConnection<RawRef> | null;
  closingIssuesReferences?: RawConnection<RawRef> | null;
}

export interface RawItem {
  id: string;
  type?: string | null;
  isArchived?: boolean | null;
  content?: RawContent | null;
  fieldValues?: RawConnection<RawFieldValue> | null;
}

export interface RawProject {
  id: string;
  title: string;
  url: string;
  shortDescription?: string | null;
  fields?: RawConnection<RawField> | null;
  views?: RawConnection<RawView> | null;
}

/* ---------- query and mutation results ---------- */

export interface ProjectMetaData {
  viewer?: { login?: string } | null;
  owner?: { projectV2?: RawProject | null } | null;
}

export interface ProjectItemsData {
  node?: {
    items?: (RawConnection<RawItem> & { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } | null }) | null;
  } | null;
}

export interface ItemData {
  node?: RawItem | null;
}

export interface AddDraftData {
  addProjectV2DraftIssue?: { projectItem?: { id?: string } | null } | null;
}

export interface AddExistingData {
  addProjectV2ItemById?: { item?: { id?: string } | null } | null;
}

export interface ResolveContentData {
  resource?: { id?: string } | null;
}
