import { describe, expect, it } from "vitest";
import { GitHubClient, type Transport } from "../src/github/client";

/** The JSON body GitHubClient posts. */
type GqlBody = { query: string; variables: Record<string, unknown> };

const meta = {
  data: {
    viewer: { login: "eroniki" },
    owner: {
      projectV2: {
        id: "PVT_1",
        title: "My board",
        url: "https://github.com/users/eroniki/projects/1",
        shortDescription: null,
        fields: {
          nodes: [
            { id: "F1", name: "Title", dataType: "TITLE" },
            { id: "F2", name: "Status", dataType: "SINGLE_SELECT", options: [{ id: "o1", name: "Todo", color: "GRAY" }] },
            {
              id: "F3",
              name: "Sprint",
              dataType: "ITERATION",
              configuration: {
                iterations: [{ id: "i2", title: "S2", startDate: "2026-12-01", duration: 14 }],
                completedIterations: [{ id: "i1", title: "S1", startDate: "2026-11-17", duration: 14 }],
              },
            },
          ],
        },
        views: {
          nodes: [
            {
              id: "V2",
              number: 2,
              name: "Table",
              layout: "TABLE_LAYOUT",
              filter: "is:open",
              groupByFields: { nodes: [{ id: "F2" }] },
              verticalGroupByFields: { nodes: [] },
              sortByFields: { nodes: [{ direction: "DESC", field: { id: "F3" } }] },
              fields: { nodes: [{ id: "F1" }, { id: "F2" }] },
            },
            {
              id: "V1",
              number: 1,
              name: "Board",
              layout: "BOARD_LAYOUT",
              filter: null,
              groupByFields: { nodes: [] },
              verticalGroupByFields: { nodes: [{ id: "F2" }] },
              sortByFields: { nodes: [] },
              fields: { nodes: [] },
            },
          ],
        },
      },
    },
  },
};

const page = (ids: string[], hasNextPage: boolean) => ({
  data: {
    node: {
      items: {
        pageInfo: { hasNextPage, endCursor: hasNextPage ? "CUR" : null },
        nodes: ids.map((id) => ({
          id,
          type: "ISSUE",
          isArchived: false,
          content: {
            title: `Issue ${id}`,
            number: 7,
            url: "https://github.com/eroniki/x/issues/7",
            state: "OPEN",
            repository: { nameWithOwner: "eroniki/x" },
            milestone: null,
            assignees: { nodes: [{ login: "eroniki" }] },
            labels: { nodes: [{ name: "bug" }] },
          },
          fieldValues: {
            nodes: [
              { __typename: "ProjectV2ItemFieldSingleSelectValue", name: "Todo", optionId: "o1", field: { id: "F2" } },
              { __typename: "ProjectV2ItemFieldDateValue", date: "2026-12-03T00:00:00Z", field: { id: "F9" } },
              { __typename: "ProjectV2ItemFieldRepositoryValue" },
            ],
          },
        })),
      },
    },
  },
});

describe("GitHubClient", () => {
  it("loads metadata and paginates items", async () => {
    const calls: { variables: Record<string, unknown>; auth: string }[] = [];
    const transport: Transport = async (_url, body, headers) => {
      const { variables } = JSON.parse(body) as GqlBody;
      calls.push({ variables, auth: headers.Authorization });
      if (calls.length === 1) return { status: 200, json: meta };
      return { status: 200, json: variables.after ? page(["b"], false) : page(["a"], true) };
    };
    const { project, viewer } = await new GitHubClient("tok", transport).loadProject({
      ownerType: "user",
      owner: "eroniki",
      number: 1,
    });
    expect(viewer).toBe("eroniki");
    expect(calls.map((c) => c.variables.after ?? null)).toEqual([null, null, "CUR"]);
    expect(calls[0].auth).toBe("Bearer tok");
    expect(project.views.map((v) => [v.number, v.layout])).toEqual([
      [1, "board"],
      [2, "table"],
    ]);
    expect(project.views[1].sortBy).toEqual([{ fieldId: "F3", direction: "DESC" }]);
    expect(project.fields[2].iterations?.map((i) => [i.id, i.completed])).toEqual([
      ["i1", true],
      ["i2", false],
    ]);
    expect(project.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(project.items[0].values).toEqual({
      F2: { kind: "singleSelect", optionId: "o1", name: "Todo" },
      F9: { kind: "date", date: "2026-12-03" },
    });
    expect(project.items[0].labels).toEqual(["bug"]);
  });

  it("surfaces GraphQL errors and missing projects", async () => {
    const errors: Transport = async () => ({ status: 200, json: { errors: [{ message: "Bad credentials" }] } });
    await expect(new GitHubClient("t", errors).graphql("q", {})).rejects.toThrow("Bad credentials");
    const missing: Transport = async () => ({ status: 200, json: { data: { viewer: { login: "x" }, owner: null } } });
    await expect(
      new GitHubClient("t", missing).loadProject({ ownerType: "organization", owner: "acme", number: 9 }),
    ).rejects.toThrow(/not found/);
    await expect(new GitHubClient("", missing).graphql("q", {})).rejects.toThrow(/No GitHub token/);
  });
});

describe("GitHubClient writes", () => {
  it("sends the right mutations", async () => {
    const sent: { query: string; variables: Record<string, unknown> }[] = [];
    const transport: Transport = async (_u, body) => {
      const parsed = JSON.parse(body) as GqlBody;
      sent.push(parsed);
      if (parsed.query.includes("resource(url")) return { status: 200, json: { data: { resource: { id: "I_1" } } } };
      if (parsed.query.includes("addProjectV2ItemById"))
        return { status: 200, json: { data: { addProjectV2ItemById: { item: { id: "PVTI_9" } } } } };
      if (parsed.query.includes("query ProjectItem("))
        return {
          status: 200,
          json: { data: { node: { id: "PVTI_9", type: "ISSUE", isArchived: false, content: { id: "I_1", title: "T" }, fieldValues: { nodes: [] } } } },
        };
      return { status: 200, json: { data: {} } };
    };
    const c = new GitHubClient("t", transport);
    await c.setFieldValue("P", "I", "F", { singleSelectOptionId: "o" });
    await c.clearFieldValue("P", "I", "F");
    await c.move("P", "I", null);
    await c.setTitle("PULL_REQUEST", "PR_1", "New");
    const added = await c.addExisting("P", "https://github.com/a/b/issues/1");
    expect(sent[0].query).toContain("updateProjectV2ItemFieldValue");
    expect(sent[0].variables).toEqual({ projectId: "P", itemId: "I", fieldId: "F", value: { singleSelectOptionId: "o" } });
    expect(sent[1].query).toContain("clearProjectV2ItemFieldValue");
    expect(sent[2].variables).toEqual({ projectId: "P", itemId: "I", afterId: null });
    expect(sent[3].query).toContain("updatePullRequest");
    expect(sent[3].variables).toEqual({ id: "PR_1", title: "New" });
    expect(added).toMatchObject({ id: "PVTI_9", contentId: "I_1", title: "T" });
  });

  it("explains when a URL is not an issue or PR", async () => {
    const transport: Transport = async () => ({ status: 200, json: { data: { resource: null } } });
    await expect(new GitHubClient("t", transport).addExisting("P", "https://github.com/a/b/issues/404")).rejects.toThrow(
      /Couldn't find an issue/,
    );
  });
});
