import { describe, expect, it } from "vitest";
import type { IssueRef, Item, Project } from "../src/model";
import { GitHubClient, type Transport } from "../src/github/client";
import { normalizeItem } from "../src/github/normalize";
import { fieldTag, itemTags, mergeTags, normalizePrefix, relationFrontmatter, tagSlug, wikilink } from "../src/sync/graphFields";
import { frontmatterFor, plainRefs } from "../src/sync/noteModel";
import { NoteSync, type NoteRecord, type NoteStore, type SnapshotStore } from "../src/sync/NoteSync";
import { ProjectEditor } from "../src/edit/ProjectEditor";
import { blockedNodes, buildGraph, type EdgeKind } from "../src/graph/graphModel";
import { layoutGraph, layoutCluster } from "../src/graph/graphLayout";
import { colorGroups, colorOf, colorTargets, hexToRgb, mergeColorGroups } from "../src/graph/graphColors";
import { makeProject } from "./fixtures";

/** The JSON body GitHubClient posts. */
type GqlBody = { query: string; variables: Record<string, unknown> };

const URL = "https://github.com/users/eroniki/projects/1";
const ref = (number: number, title = `Issue ${number}`, repository = "eroniki/app", state = "OPEN"): IssueRef => ({
  type: "ISSUE",
  title,
  repository,
  number,
  state,
  url: `https://github.com/${repository}/issues/${number}`,
});
const rel = (r: Partial<NonNullable<Item["relations"]>>): Item["relations"] => ({
  subIssues: [],
  blockedBy: [],
  blocking: [],
  linked: [],
  ...r,
});

/** Fixture: #1 blocked by #2, #2 is a sub-issue of #9 (not on the project), PR #3 closes #1. */
function relatedProject(): Project {
  const p = makeProject();
  const [a, b, c] = p.items;
  a.relations = rel({ blockedBy: [ref(2, "Write docs")], linked: [{ ...ref(3, "Ship v1"), type: "PULL_REQUEST" }] });
  b.relations = rel({ parent: ref(9, "Epic: launch"), blocking: [ref(1, "Fix login bug")] });
  c.relations = rel({ linked: [ref(1, "Fix login bug")] });
  return p;
}

describe("field tags", () => {
  it("makes tags Obsidian accepts", () => {
    expect(tagSlug("In Progress")).toBe("in-progress");
    expect(tagSlug("🔥 Hot / now!")).toBe("hot-now");
    expect(tagSlug("Priorité")).toBe("priorite");
    expect(normalizePrefix(" #GH/ Work ")).toBe("gh/work");
    expect(normalizePrefix("")).toBe("");
    expect(fieldTag("gh", "Due date", "")).toBeUndefined();
  });

  it("tags an item's single selects, iterations, people and labels", () => {
    const p = makeProject();
    expect(itemTags(p, p.items[0], "gh")).toEqual([
      "gh/status/in-progress",
      "gh/sprint/sprint-2",
      "gh/assignee/eroniki",
      "gh/label/bug",
      "gh/type/issue",
      "gh/state/open",
    ]);
    expect(itemTags(p, p.items[0], "")).toEqual([]);
  });

  it("keeps the user's own tags and replaces ours", () => {
    expect(mergeTags(["idea", "gh/status/todo", "#gh/old"], ["gh/status/done"], "gh")).toEqual(["idea", "gh/status/done"]);
    expect(mergeTags("idea, later", ["gh/x/y"], "gh")).toEqual(["idea", "later", "gh/x/y"]);
    expect(mergeTags(undefined, [], "gh")).toEqual([]);
    expect(mergeTags(["ghost"], [], "gh")).toEqual(["ghost"]);
  });

  it("writes tags into frontmatter only when a prefix is set", () => {
    const p = makeProject();
    expect(frontmatterFor(p, p.items[1], URL)).not.toHaveProperty("tags");
    expect(frontmatterFor(p, p.items[1], URL, { tagPrefix: "gh", existingTags: ["mine"] }).tags).toEqual([
      "mine",
      "gh/status/todo",
      "gh/sprint/sprint-3",
      "gh/label/docs",
      "gh/type/issue",
      "gh/state/open",
    ]);
  });
});

describe("relations", () => {
  it("reads parent, sub-issues, dependencies and linked PRs from GitHub", () => {
    const raw = (content: Record<string, unknown>) => ({ id: "PVTI", type: "ISSUE", isArchived: false, content, fieldValues: { nodes: [] } });
    const node = (n: number, typename = "Issue") => ({
      __typename: typename,
      id: `I${n}`,
      title: `T${n}`,
      number: n,
      url: `u${n}`,
      state: "OPEN",
      repository: { nameWithOwner: "o/r" },
    });
    const item = normalizeItem(
      raw({
        title: "x",
        parent: node(1),
        subIssues: { nodes: [node(2), null] },
        blockedBy: { nodes: [node(3)] },
        blocking: { nodes: [] },
        closedByPullRequestsReferences: { nodes: [node(4, "PullRequest")] },
      }),
    );
    expect(item.relations?.parent).toMatchObject({ number: 1, repository: "o/r", type: "ISSUE" });
    expect(item.relations?.subIssues.map((r) => r.number)).toEqual([2]);
    expect(item.relations?.blockedBy.map((r) => r.number)).toEqual([3]);
    expect(item.relations?.linked[0]).toMatchObject({ number: 4, type: "PULL_REQUEST" });
    expect(normalizeItem(raw({ title: "old server" })).relations).toBeUndefined();
    expect(normalizeItem(raw({ title: "pr", prState: "MERGED", closingIssuesReferences: { nodes: [node(5)] } }))).toMatchObject({
      state: "MERGED",
      relations: { linked: [{ number: 5 }] },
    });
  });

  it("writes relations as properties, linked when possible", () => {
    const p = relatedProject();
    const [a, b, c, d] = p.items;
    expect(relationFrontmatter(a, plainRefs)).toEqual({
      parent: null,
      sub_issues: [],
      blocked_by: ["eroniki/app#2"],
      blocking: [],
      pull_requests: ["eroniki/app#3"],
    });
    expect(relationFrontmatter(c, plainRefs)).toEqual({ closes: ["eroniki/app#1"] });
    expect(relationFrontmatter(d, plainRefs)).toBeUndefined(); // draft
    expect(relationFrontmatter(b, () => "[[X]]")).toMatchObject({ parent: "[[X]]", blocking: ["[[X]]"] });
    expect(wikilink("GH/Fix bug.md")).toBe("[[GH/Fix bug|Fix bug]]");
    expect(wikilink("Fix bug.md")).toBe("[[Fix bug]]");
  });

  it("falls back to a query without relations on servers that lack them", async () => {
    const queries: string[] = [];
    const transport: Transport = async (_u, body) => {
      const { query } = JSON.parse(body) as GqlBody;
      queries.push(query);
      if (query.includes("blockedBy")) return { status: 200, json: { errors: [{ message: "Field 'blockedBy' doesn't exist on type 'Issue'" }] } };
      return { status: 200, json: { data: { node: { id: "PVTI_1", type: "ISSUE", isArchived: false, content: { title: "T" }, fieldValues: { nodes: [] } } } } };
    };
    const transportAdd: Transport = async (u, body, h) => {
      const parsed = JSON.parse(body) as GqlBody;
      if (parsed.query.includes("resource(url")) return { status: 200, json: { data: { resource: { id: "I_1" } } } };
      if (parsed.query.includes("addProjectV2ItemById")) return { status: 200, json: { data: { addProjectV2ItemById: { item: { id: "PVTI_1" } } } } };
      return transport(u, body, h);
    };
    const c2 = new GitHubClient("t", transportAdd, "https://ghes.example/api/graphql");
    const item = await c2.addExisting("P", "https://ghes.example/o/r/issues/1");
    expect(item.title).toBe("T");
    expect(queries.filter((q) => q.includes("blockedBy")).length).toBe(1);
    // Remembered: the next read skips the relation fields straight away.
    await c2.addExisting("P", "https://ghes.example/o/r/issues/1");
    expect(queries.filter((q) => q.includes("blockedBy")).length).toBe(1);
  });
});

class MemoryStore implements NoteStore {
  notes = new Map<string, NoteRecord>();
  async list(folder: string) {
    return [...this.notes.values()].filter((n) => n.path.startsWith(folder + "/")).map((n) => ({ ...n, frontmatter: { ...n.frontmatter } }));
  }
  async create(folder: string, fileName: string, frontmatter: Record<string, unknown>) {
    const rec = { path: `${folder}/${fileName}`, basename: fileName.replace(/\.md$/, ""), frontmatter: { ...frontmatter } };
    this.notes.set(rec.path, rec);
    return rec;
  }
  async update(path: string, fm: Record<string, unknown>) {
    const n = this.notes.get(path)!;
    n.frontmatter = { ...n.frontmatter, ...fm };
  }
  byTitle(title: string) {
    return [...this.notes.values()].find((n) => n.frontmatter.title === title)!.frontmatter;
  }
}

const snapshots = (): SnapshotStore => {
  const m = new Map<string, Record<string, unknown>>();
  return { get: (u, i) => m.get(u + i), set: (u, i, fm) => void m.set(u + i, fm), save: async () => {} };
};

describe("note sync with links and tags", () => {
  it("links item notes to each other and tags them", async () => {
    const project = relatedProject();
    const store = new MemoryStore();
    const editor = new ProjectEditor({} as never, () => project, { changed: () => {}, failed: () => {} });
    const sync = new NoteSync(store, snapshots(), () => ({
      tagPrefix: "gh",
      notePathFor: (key) => (key === "eroniki/app#9" ? "Epics/Launch.md" : undefined),
    }));
    await sync.syncAll({ url: URL, project, editor }, "GH");

    const a = store.byTitle("Fix login bug");
    expect(a.blocked_by).toEqual(["[[GH/Write docs|Write docs]]"]);
    expect(a.pull_requests).toEqual(["[[GH/Ship v1|Ship v1]]"]);
    expect(a.tags).toContain("gh/status/in-progress");
    expect(store.byTitle("Write docs").parent).toBe("[[Epics/Launch|Launch]]");
    expect(store.byTitle("Ship v1").closes).toEqual(["[[GH/Fix login bug|Fix login bug]]"]);
    expect(store.byTitle("Idea: dark mode")).not.toHaveProperty("blocked_by");

    // The user's own tags survive a sync, and a status change moves the tag.
    store.notes.get("GH/Fix login bug.md")!.frontmatter.tags = ["important", ...(a.tags as string[])];
    project.items[0].values.F_STATUS = { kind: "singleSelect", optionId: "done", name: "Done" };
    await sync.syncAll({ url: URL, project, editor }, "GH");
    const tags = store.byTitle("Fix login bug").tags as string[];
    expect(tags[0]).toBe("important");
    expect(tags).toContain("gh/status/done");
    expect(tags).not.toContain("gh/status/in-progress");
  });
});

describe("dependency graph", () => {
  const all = new Set<EdgeKind>(["parent", "blocks", "closes"]);

  it("builds edges in the direction work flows, deduplicated", () => {
    const p = relatedProject();
    const g = buildGraph(p, p.items, { kinds: all, outside: true, connectedOnly: true });
    expect(g.edges.map((e) => `${e.kind}:${e.from}>${e.to}`).sort()).toEqual([
      "blocks:eroniki/app#2>eroniki/app#1",
      "closes:eroniki/app#3>eroniki/app#1",
      "parent:eroniki/app#9>eroniki/app#2",
    ]);
    expect(g.nodes.find((n) => n.id === "eroniki/app#9")?.item).toBeUndefined(); // outside the project
    expect(g.nodes.some((n) => n.title === "Idea: dark mode")).toBe(false); // not linked
    expect([...blockedNodes(g)]).toEqual(["eroniki/app#1"]);
  });

  it("respects the toggles and the filter", () => {
    const p = relatedProject();
    const inside = buildGraph(p, p.items, { kinds: all, outside: false, connectedOnly: true });
    expect(inside.nodes.some((n) => n.id === "eroniki/app#9")).toBe(false);
    const onlyBlocks = buildGraph(p, p.items, { kinds: new Set(["blocks"]), outside: true, connectedOnly: false });
    expect(onlyBlocks.edges.map((e) => e.kind)).toEqual(["blocks"]);
    expect(onlyBlocks.nodes.length).toBe(p.items.length);
    // #2 filtered out: its edges go, and it doesn't come back as an "outside" node.
    const filtered = buildGraph(p, p.items.filter((i) => i.number !== 2), { kinds: all, outside: true, connectedOnly: true });
    expect(filtered.nodes.some((n) => n.id === "eroniki/app#2")).toBe(false);
    expect(filtered.edges.map((e) => e.kind)).toEqual(["closes"]);
  });

  it("lays out left to right and survives cycles", () => {
    const edges = [
      { from: "a", to: "b", kind: "blocks" as const },
      { from: "b", to: "c", kind: "blocks" as const },
      { from: "a", to: "c", kind: "parent" as const },
      { from: "x", to: "y", kind: "blocks" as const },
      { from: "y", to: "x", kind: "blocks" as const }, // cycle
    ];
    const l = layoutGraph(["a", "b", "c", "x", "y", "lonely"], edges);
    const x = (id: string) => l.pos.get(id)!.x;
    expect(x("a")).toBeLessThan(x("b"));
    expect(x("b")).toBeLessThan(x("c"));
    expect(x("x")).not.toBe(x("y"));
    expect(l.pos.size).toBe(6);
    // Clusters don't overlap: the second cluster and the loose node sit below the first.
    const yA = l.pos.get("a")!.y;
    expect(l.pos.get("x")!.y).toBeGreaterThan(yA);
    expect(l.pos.get("lonely")!.y).toBeGreaterThan(l.pos.get("x")!.y);
    expect(l.height).toBeGreaterThan(0);
  });

  it("keeps a short chain next to what it feeds", () => {
    const { layers } = layoutCluster(["a", "b", "c", "d"], [
      { from: "a", to: "b", kind: "blocks" },
      { from: "b", to: "c", kind: "blocks" },
      { from: "d", to: "c", kind: "blocks" },
    ]);
    expect(layers).toEqual([["a"], ["b", "d"], ["c"]]);
  });
});

describe("graph colors", () => {
  it("uses GitHub's option colors and tag queries", () => {
    const p = makeProject();
    const targets = colorTargets(p);
    expect(targets.map((t) => t.name)).toEqual(["Status", "Sprint", "assignee", "label", "state"]);
    const status = targets[0];
    expect(colorOf(status, p.items[2])).toBe("#3fb950"); // Done → GREEN
    const groups = colorGroups("gh", status);
    expect(groups[0]).toEqual({ query: "tag:#gh/status/todo", color: { a: 1, rgb: hexToRgb("#9198a1") } });
  });

  it("replaces only the groups it made", () => {
    const mine = { query: "tag:#gh/status/todo", color: { a: 1, rgb: 1 } };
    const user = { query: "path:Daily", color: { a: 1, rgb: 2 } };
    const fresh = { query: "tag:#gh/sprint/sprint-1", color: { a: 1, rgb: 3 } };
    expect(mergeColorGroups([mine, user], [fresh], "gh")).toEqual([fresh, user]);
    expect(mergeColorGroups(undefined, [fresh], "gh")).toEqual([fresh]);
  });
});
