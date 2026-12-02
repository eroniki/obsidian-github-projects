import type { ProjectRef } from "./projectUrl";

const FIELD_REF = `... on ProjectV2FieldCommon { id name }`;

function ownerSelector(ref: ProjectRef): string {
  return ref.ownerType === "organization" ? "organization(login: $owner)" : "user(login: $owner)";
}

/** Project metadata: fields and saved views. */
export function projectMetaQuery(ref: ProjectRef): string {
  return `query ProjectMeta($owner: String!, $number: Int!) {
  viewer { login }
  owner: ${ownerSelector(ref)} {
    projectV2(number: $number) {
      id
      title
      url
      shortDescription
      fields(first: 100) {
        nodes {
          ... on ProjectV2FieldCommon { id name dataType }
          ... on ProjectV2SingleSelectField { options { id name color } }
          ... on ProjectV2IterationField {
            configuration {
              iterations { id title startDate duration }
              completedIterations { id title startDate duration }
            }
          }
        }
      }
      views(first: 50) {
        nodes {
          id
          number
          name
          layout
          filter
          groupByFields(first: 5) { nodes { ${FIELD_REF} } }
          verticalGroupByFields(first: 5) { nodes { ${FIELD_REF} } }
          sortByFields(first: 5) { nodes { direction field { ${FIELD_REF} } } }
          fields(first: 100) { nodes { ${FIELD_REF} } }
        }
      }
    }
  }
}`;
}

const VALUE_FIELD = `field { ${FIELD_REF} }`;

const REF = `__typename id title number url state repository { nameWithOwner }`;

/** Parent, sub-issues, dependencies and linked pull requests. Older GitHub servers lack some of these. */
const ISSUE_RELATIONS = `
      parent { ${REF} }
      subIssues(first: 50) { nodes { ${REF} } }
      blockedBy(first: 25) { nodes { ${REF} } }
      blocking(first: 25) { nodes { ${REF} } }
      closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { ${REF} } }`;
const PR_RELATIONS = `
      closingIssuesReferences(first: 10) { nodes { ${REF} } }`;

/** Everything the plugin reads about one project item. */
export function itemFields(relations = true): string {
  return `
  id
  type
  isArchived
  content {
    ... on Issue {
      id title number url state
      repository { nameWithOwner }
      milestone { title }
      assignees(first: 20) { nodes { login } }
      labels(first: 30) { nodes { name } }${relations ? ISSUE_RELATIONS : ""}
    }
    ... on PullRequest {
      id title number url prState: state
      repository { nameWithOwner }
      milestone { title }
      assignees(first: 20) { nodes { login } }
      labels(first: 30) { nodes { name } }${relations ? PR_RELATIONS : ""}
    }
    ... on DraftIssue {
      id title
      assignees(first: 20) { nodes { login } }
    }
  }
  fieldValues(first: 100) {
    nodes {
      __typename
      ... on ProjectV2ItemFieldTextValue { text ${VALUE_FIELD} }
      ... on ProjectV2ItemFieldNumberValue { number ${VALUE_FIELD} }
      ... on ProjectV2ItemFieldDateValue { date ${VALUE_FIELD} }
      ... on ProjectV2ItemFieldSingleSelectValue { name optionId ${VALUE_FIELD} }
      ... on ProjectV2ItemFieldIterationValue { title iterationId startDate duration ${VALUE_FIELD} }
    }
  }`;
}

/** One page of project items with their field values. */
export function projectItemsQuery(relations = true): string {
  return `query ProjectItems($id: ID!, $after: String) {
  node(id: $id) {
    ... on ProjectV2 {
      items(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { ${itemFields(relations)} }
      }
    }
  }
}`;
}

/** A single item, used after creating or adding one. */
export function itemQuery(relations = true): string {
  return `query ProjectItem($id: ID!) {
  node(id: $id) { ... on ProjectV2Item { ${itemFields(relations)} } }
}`;
}

/* ---------- mutations ---------- */

export const UPDATE_FIELD_VALUE = `mutation UpdateValue($projectId: ID!, $itemId: ID!, $fieldId: ID!, $value: ProjectV2FieldValue!) {
  updateProjectV2ItemFieldValue(input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: $value }) {
    projectV2Item { id }
  }
}`;

export const CLEAR_FIELD_VALUE = `mutation ClearValue($projectId: ID!, $itemId: ID!, $fieldId: ID!) {
  clearProjectV2ItemFieldValue(input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId }) {
    projectV2Item { id }
  }
}`;

export const ADD_DRAFT = `mutation AddDraft($projectId: ID!, $title: String!, $body: String) {
  addProjectV2DraftIssue(input: { projectId: $projectId, title: $title, body: $body }) {
    projectItem { id }
  }
}`;

export const RESOLVE_CONTENT = `query ResolveContent($url: URI!) {
  resource(url: $url) {
    __typename
    ... on Issue { id }
    ... on PullRequest { id }
  }
}`;

export const ADD_EXISTING = `mutation AddExisting($projectId: ID!, $contentId: ID!) {
  addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
    item { id }
  }
}`;

export const ARCHIVE_ITEM = `mutation Archive($projectId: ID!, $itemId: ID!) {
  archiveProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) { item { id } }
}`;

export const UNARCHIVE_ITEM = `mutation Unarchive($projectId: ID!, $itemId: ID!) {
  unarchiveProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) { item { id } }
}`;

export const MOVE_ITEM = `mutation Move($projectId: ID!, $itemId: ID!, $afterId: ID) {
  updateProjectV2ItemPosition(input: { projectId: $projectId, itemId: $itemId, afterId: $afterId }) {
    clientMutationId
  }
}`;

export const UPDATE_DRAFT_TITLE = `mutation UpdateDraft($draftIssueId: ID!, $title: String!) {
  updateProjectV2DraftIssue(input: { draftIssueId: $draftIssueId, title: $title }) { draftIssue { id } }
}`;

export const UPDATE_ISSUE_TITLE = `mutation UpdateIssue($id: ID!, $title: String!) {
  updateIssue(input: { id: $id, title: $title }) { issue { id } }
}`;

export const UPDATE_PR_TITLE = `mutation UpdatePr($id: ID!, $title: String!) {
  updatePullRequest(input: { pullRequestId: $id, title: $title }) { pullRequest { id } }
}`;
