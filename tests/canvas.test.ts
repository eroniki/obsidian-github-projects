import { describe, expect, it } from "vitest";
import type { View } from "../src/model";
import { githubCanvas } from "../src/canvas/fromGitHub";
import { buildCanvas } from "../src/canvas/boardCanvas";
import { ITER, STATUS, makeProject } from "./fixtures";

const view = (extra: Partial<View> = {}): View => ({
  id: "V1",
  number: 2,
  name: "Board",
  layout: "board",
  filter: "",
  groupBy: [],
  verticalGroupBy: [STATUS],
  sortBy: [],
  visibleFields: [],
  ...extra,
});

describe("GitHub on the board canvas", () => {
  const ctx = { viewer: "eroniki", today: "2026-12-15" };

  it("puts each item in its status column, with GitHub's option colors", () => {
    const project = makeProject();
    const board = githubCanvas({ project, view: view(), ...ctx, noteFor: (i) => (i.id === "a" ? "GitHub/1.md" : undefined) });
    expect(board).toMatchObject({ title: "Roadmap - Board", source: "GitHub", url: `${project.url}/views/2` });
    const cols = board.lanes[0].columns;
    expect(cols.map((c) => c.title)).toEqual(["No Status", "Todo", "In Progress", "Done"]);
    expect(cols.find((c) => c.title === "In Progress")?.color).toBe("YELLOW");
    const fix = cols.find((c) => c.title === "In Progress")?.cards[0];
    expect(fix).toMatchObject({ key: "app #1", state: "open", kind: "Issue", assignees: ["@eroniki"], note: "GitHub/1.md" });
    expect(fix?.labels).toEqual([{ name: "bug" }]);
    // The column field isn't repeated on the card; empty fields are left out.
    expect(fix?.fields.map((f) => f.name)).toEqual(["Sprint", "Estimate", "Due date"]);
    const ship = cols.find((c) => c.title === "Done")?.cards[0];
    expect(ship).toMatchObject({ state: "done", kind: "Pull request" });
    const draft = cols[0].cards.find((c) => c.title.startsWith("Idea"));
    expect(draft).toMatchObject({ key: "Draft", state: "draft" });
  });

  it("uses the view's group-by as swimlanes and its saved filter only", () => {
    const board = githubCanvas({ project: makeProject(), view: view({ groupBy: [ITER], filter: "label:bug,docs" }), ...ctx });
    expect(board.lanes.map((l) => l.title)).toEqual(["Sprint 2", "Sprint 3"]);
    expect(board.lanes[0].columns.flatMap((c) => c.cards.map((k) => k.title))).toEqual(["Fix login bug"]);
    const fix = board.lanes[0].columns.flatMap((c) => c.cards)[0];
    expect(fix.fields.some((f) => f.name === "Sprint")).toBe(false);
    expect(board.subtitle).toContain("label:bug,docs");
    const canvas = buildCanvas(board);
    expect(canvas.nodes.filter((n) => n.type === "text" && n.id.startsWith("obc-card-"))).toHaveLength(2);
  });
});
