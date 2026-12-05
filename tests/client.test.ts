import { describe, expect, it } from "vitest";
import { GitHubClient, rateLimitWaitMs, type HttpResponse, type Transport } from "../src/github/client";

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

describe("rate limiting", () => {
  const ok: HttpResponse = { status: 200, json: { data: { viewer: { login: "x" } } } };
  const ENDPOINT = "https://api.github.com/graphql";

  /** A client whose transport answers from `replies` in order and whose sleeps are recorded, not waited. */
  function client(replies: HttpResponse[]) {
    const waits: number[] = [];
    let calls = 0;
    const transport: Transport = async () => replies[Math.min(calls++, replies.length - 1)];
    const c = new GitHubClient("t", transport, ENDPOINT, async (ms) => void waits.push(ms));
    return { c, waits, calls: () => calls };
  }

  it("waits for Retry-After and retries, for reads and writes alike", async () => {
    const t = client([{ status: 403, json: { message: "secondary rate limit" }, headers: { "Retry-After": "3" } }, ok]);
    expect(await t.c.graphql("q", {})).toEqual({ viewer: { login: "x" } });
    expect(t.waits).toEqual([3000]);
    expect(t.calls()).toBe(2);
  });

  it("retries GraphQL's 200 RATE_LIMITED answer", async () => {
    const limited = { status: 200, json: { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }, headers: { "retry-after": "1" } };
    const t = client([limited, ok]);
    await t.c.graphql("q", {});
    expect(t.waits).toEqual([1000]);
  });

  it("gives up after two retries", async () => {
    const t = client([{ status: 429, json: null, headers: { "retry-after": "2" } }]);
    await expect(t.c.graphql("q", {})).rejects.toThrow(/rate limiting/);
    expect(t.waits).toEqual([2000, 2000]);
    expect(t.calls()).toBe(3);
  });

  it("doesn't hold the view for a long wait, and says when to try again", async () => {
    const t = client([{ status: 403, json: { message: "API rate limit exceeded" }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) } }]);
    await expect(t.c.graphql("q", {})).rejects.toThrow(/Try again in 10 minutes/);
    expect(t.waits).toEqual([]);
    expect(t.calls()).toBe(1);
  });

  it("works out the wait from GitHub's headers", () => {
    const now = 1_000_000_000_000;
    expect(rateLimitWaitMs({ status: 429, json: null, headers: { "retry-after": "5" } }, now)).toBe(5000);
    expect(
      rateLimitWaitMs({ status: 403, json: null, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 4) } }, now),
    ).toBe(4000);
    // A secondary limit without headers: GitHub asks for at least a minute.
    expect(rateLimitWaitMs({ status: 403, json: { message: "You have exceeded a secondary rate limit" } }, now)).toBe(60_000);
    // A plain 403 (no access) is not a rate limit.
    expect(rateLimitWaitMs({ status: 403, json: { message: "Resource not accessible" } }, now)).toBeUndefined();
    expect(rateLimitWaitMs(ok, now)).toBeUndefined();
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
