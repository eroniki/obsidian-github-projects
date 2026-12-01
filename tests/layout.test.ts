import { describe, expect, it } from "vitest";
import type { View } from "../src/model";
import { applyView, boardColumnField, groupItems } from "../src/views/layout";
import { EST, ITER, STATUS, makeProject } from "./fixtures";

const project = makeProject();
const ctx = { viewer: "eroniki", today: "2026-12-01" };
const view = (p: Partial<View> = {}): View => ({
  id: "V",
  number: 1,
  name: "Board",
  layout: "board",
  filter: "",
  groupBy: [],
  verticalGroupBy: [],
  sortBy: [],
  visibleFields: [],
  ...p,
});

describe("layout", () => {
  it("defaults board columns to Status and keeps option order with No Status first", () => {
    const v = view();
    const field = boardColumnField(project, v);
    expect(field?.id).toBe(STATUS);
    const { items } = applyView(project, v, ctx);
    const cols = groupItems(items, field, true);
    expect(cols.map((c) => [c.title, c.items.map((i) => i.id)])).toEqual([
      ["No Status", ["d"]],
      ["Todo", ["b"]],
      ["In Progress", ["a"]],
      ["Done", ["c"]],
    ]);
  });
  it("uses the view's column field and hides completed iterations without items", () => {
    const v = view({ verticalGroupBy: [ITER], filter: "-is:pr" });
    const { items } = applyView(project, v, ctx);
    const cols = groupItems(items, boardColumnField(project, v), true);
    expect(cols.map((c) => c.title)).toEqual(["No Sprint", "Sprint 2", "Sprint 3"]);
  });
  it("sorts by number descending with empty values last", () => {
    const { items } = applyView(project, view({ sortBy: [{ fieldId: EST, direction: "DESC" }] }), ctx);
    expect(items.map((i) => i.id)).toEqual(["c", "a", "b", "d"]);
  });
  it("sorts single selects by option order", () => {
    const { items } = applyView(project, view({ sortBy: [{ fieldId: STATUS, direction: "ASC" }] }), ctx);
    expect(items.map((i) => i.id)).toEqual(["b", "a", "c", "d"]);
  });
  it("combines the view filter with a quick filter", () => {
    const { items } = applyView(project, view({ filter: "is:issue" }), ctx, "label:bug");
    expect(items.map((i) => i.id)).toEqual(["a"]);
  });
});
