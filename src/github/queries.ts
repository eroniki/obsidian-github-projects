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

/** One page of project items with their field values. */
export const PROJECT_ITEMS_QUERY = `query ProjectItems($id: ID!, $after: String) {
  node(id: $id) {
    ... on ProjectV2 {
      items(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          type
          isArchived
          content {
            ... on Issue {
              title number url state
              repository { nameWithOwner }
              milestone { title }
              assignees(first: 20) { nodes { login } }
              labels(first: 30) { nodes { name } }
            }
            ... on PullRequest {
              title number url state
              repository { nameWithOwner }
              milestone { title }
              assignees(first: 20) { nodes { login } }
              labels(first: 30) { nodes { name } }
            }
            ... on DraftIssue {
              title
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
          }
        }
      }
    }
  }
}`;
