import { beforeEach, describe, expect, it } from "vitest";
import type { FieldValueInput, ProjectApi } from "../src/github/client";
import type { Item, Project } from "../src/model";
import { ProjectEditor, moveLocal } from "../src/edit/ProjectEditor";
import { currentRaw, isContentUrl, parseFieldInput, rawForGroupKey } from "../src/edit/fieldInput";
import { DUE, EST, ITER, STATUS, makeProject } from "./fixtures";

type Call = [string, ...unknown[]];

class FakeApi implements ProjectApi {
  calls: Call[] = [];
  failOn?: string;
  private maybeFail(name: string) {
    if (this.failOn === name) throw new Error(`${name} refused`);
  }
  async setFieldValue(_p: string, itemId: string, fieldId: string, value: FieldValueInput) {
    this.calls.push(["set", itemId, fieldId, value]);
    this.maybeFail("set");
  }
  async clearFieldValue(_p: string, itemId: string, fieldId: string) {
    this.calls.push(["clear", itemId, fieldId]);
    this.maybeFail("clear");
  }
  async addDraft(_p: string, title: string): Promise<Item> {
    this.calls.push(["draft", title]);
    this.maybeFail("draft");
    return { id: "new", type: "DRAFT_ISSUE", contentId: "DI_1", title, assignees: [], labels: [], archived: false, values: {} };
  }
  async addExisting(_p: string, url: string): Promise<Item> {
    this.calls.push(["existing", url]);
    return { id: "b", type: "ISSUE", title: "Write docs (fresh)", assignees: [], labels: [], archived: false, values: {} };
  }
  async archive(_p: string, itemId: string) {
    this.calls.push(["archive", itemId]);
    this.maybeFail("archive");
  }
  async unarchive(_p: string, itemId: string) {
    this.calls.push(["unarchive", itemId]);
  }
  async move(_p: string, itemId: string, afterId: string | null) {
    this.calls.push(["move", itemId, afterId]);
    this.maybeFail("move");
  }
  async setTitle(type: string, contentId: string, title: string) {
    this.calls.push(["title", type, contentId, title]);
    this.maybeFail("title");
  }
}

let project: Project;
let api: FakeApi;
let editor: ProjectEditor;
let failures: string[];
let renders: number;
const item = (id: string) => project.items.find((i) => i.id === id)!;
const field = (id: string) => project.fields.find((f) => f.id === id)!;

beforeEach(() => {
  project = makeProject();
  api = new FakeApi();
  failures = [];
  renders = 0;
  editor = new ProjectEditor(api, () => project, { changed: () => renders++, failed: (m) => failures.push(m) });
});

describe("parseFieldInput", () => {
  it("converts each editable type", () => {
    expect(parseFieldInput(field(STATUS), "done")).toMatchObject({ ok: true, remote: { singleSelectOptionId: "done" } });
    expect(parseFieldInput(field(ITER), "i3")).toMatchObject({ ok: true, remote: { iterationId: "i3" } });
    expect(parseFieldInput(field(EST), " 2.5 ")).toMatchObject({ ok: true, remote: { number: 2.5 } });
    expect(parseFieldInput(field(DUE), "2026-12-31")).toMatchObject({ ok: true, remote: { date: "2026-12-31" } });
    expect(parseFieldInput(field(STATUS), "")).toEqual({ ok: true, local: undefined, remote: null });
  });
  it("rejects bad input and read-only fields", () => {
    expect(parseFieldInput(field(EST), "lots").ok).toBe(false);
    expect(parseFieldInput(field(DUE), "31/12/2026").ok).toBe(false);
    expect(parseFieldInput(field(STATUS), "nope").ok).toBe(false);
    expect(parseFieldInput(field("F_LABELS"), "bug").ok).toBe(false);
  });
  it("maps group keys and current values", () => {
    expect(rawForGroupKey(field(STATUS), "__none__")).toBe("");
    expect(rawForGroupKey(field("F_ASSIGNEES"), "eroniki")).toBeNull();
    expect(currentRaw(item("a"), field(ITER))).toBe("i2");
    expect(isContentUrl("https://github.com/eroniki/app/issues/12")).toBe(true);
    expect(isContentUrl("https://github.com/eroniki/app/pull/3#discussion")).toBe(true);
    expect(isContentUrl("Fix the thing")).toBe(false);
  });
});

describe("ProjectEditor", () => {
  it("applies a value locally before GitHub answers", async () => {
    const done = editor.setValue(item("b"), field(STATUS), "doing");
    expect(item("b").values[STATUS]).toMatchObject({ name: "In Progress" });
    expect(editor.pending).toBe(1);
    expect(await done).toBe(true);
    expect(editor.pending).toBe(0);
    expect(api.calls).toEqual([["set", "b", STATUS, { singleSelectOptionId: "doing" }]]);
  });

  it("rolls back when GitHub refuses", async () => {
    api.failOn = "set";
    expect(await editor.setValue(item("b"), field(EST), "13")).toBe(false);
    expect(item("b").values[EST]).toEqual({ kind: "number", number: 1 });
    expect(failures).toEqual(["set refused"]);
    expect(renders).toBe(2); // optimistic + rollback
  });

  it("clears a field and restores it on failure", async () => {
    expect(await editor.setValue(item("a"), field(DUE), "")).toBe(true);
    expect(item("a").values[DUE]).toBeUndefined();
    expect(api.calls).toEqual([["clear", "a", DUE]]);
    api.failOn = "clear";
    await editor.setValue(item("c"), field(DUE), "");
    expect(item("c").values[DUE]).toEqual({ kind: "date", date: "2026-11-20" });
  });

  it("moves a card to another column and position", async () => {
    const ok = await editor.moveTo(item("d"), [{ field: field(STATUS), key: "done" }], "a");
    expect(ok).toBe(true);
    expect(item("d").values[STATUS]).toMatchObject({ optionId: "done" });
    expect(project.items.map((i) => i.id)).toEqual(["a", "d", "b", "c", "e"]);
    expect(api.calls).toEqual([
      ["set", "d", STATUS, { singleSelectOptionId: "done" }],
      ["move", "d", "a"],
    ]);
  });

  it("skips unchanged fields and moves to the top with null", async () => {
    await editor.moveTo(item("c"), [{ field: field(STATUS), key: "done" }], null);
    expect(api.calls).toEqual([["move", "c", null]]);
    expect(project.items[0].id).toBe("c");
  });

  it("undoes every part of a move when one write fails", async () => {
    api.failOn = "move";
    await editor.moveTo(item("b"), [{ field: field(STATUS), key: "__none__" }, { field: field(ITER), key: "i2" }], "c");
    expect(item("b").values[STATUS]).toMatchObject({ optionId: "todo" });
    expect(item("b").values[ITER]).toMatchObject({ iterationId: "i3" });
    expect(project.items.map((i) => i.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("refuses moves along read-only fields", async () => {
    expect(await editor.moveTo(item("a"), [{ field: field("F_ASSIGNEES"), key: "alice" }])).toBe(false);
    expect(api.calls).toEqual([]);
    expect(failures[0]).toMatch(/can't be moved by Assignees/);
  });

  it("archives optimistically", async () => {
    api.failOn = "archive";
    const p = editor.archive(item("a"));
    expect(item("a").archived).toBe(true);
    await p;
    expect(item("a").archived).toBe(false);
  });

  it("edits titles of drafts", async () => {
    item("d").contentId = "DI_9";
    expect(await editor.setTitle(item("d"), " Dark mode ")).toBe(true);
    expect(item("d").title).toBe("Dark mode");
    expect(api.calls).toEqual([["title", "DRAFT_ISSUE", "DI_9", "Dark mode"]]);
    expect(await editor.setTitle(item("a"), "No content id")).toBe(false);
  });

  it("adds drafts into a column, and existing issues without duplicating", async () => {
    const added = await editor.add("New idea", [{ field: field(STATUS), key: "todo" }]);
    expect(added?.id).toBe("new");
    expect(item("new").values[STATUS]).toMatchObject({ optionId: "todo" });
    await editor.add("https://github.com/eroniki/app/issues/2");
    expect(project.items.filter((i) => i.id === "b")).toHaveLength(1);
    expect(item("b").title).toBe("Write docs (fresh)");
  });

  it("reports a failed add without changing the project", async () => {
    api.failOn = "draft";
    expect(await editor.add("Nope")).toBeUndefined();
    expect(project.items).toHaveLength(5);
    expect(failures).toEqual(["draft refused"]);
  });
});

describe("ProjectEditor ordering and stale items", () => {
  it("sends writes to GitHub one at a time, in the order they were made", async () => {
    const log: string[] = [];
    let releaseFirst!: () => void;
    api.setFieldValue = async (_p, _i, _f, value) => {
      const name = JSON.stringify(value);
      log.push(`start ${name}`);
      if (log.length === 1) await new Promise<void>((r) => (releaseFirst = r));
      log.push(`end ${name}`);
    };
    const first = editor.setValue(item("b"), field(EST), "5");
    const second = editor.setValue(item("b"), field(EST), "8");
    expect(item("b").values[EST]).toEqual({ kind: "number", number: 8 }); // both applied locally at once
    expect(editor.pending).toBe(2);
    await Promise.resolve();
    expect(log).toEqual(['start {"number":5}']);
    releaseFirst();
    await Promise.all([first, second]);
    expect(log).toEqual(['start {"number":5}', 'end {"number":5}', 'start {"number":8}', 'end {"number":8}']);
    expect(editor.pending).toBe(0);
  });

  it("keeps going after a failed write and reports when everything has settled", async () => {
    api.failOn = "clear";
    const failed = editor.setValue(item("a"), field(DUE), "");
    const ok = editor.setValue(item("a"), field(EST), "2");
    const before = editor.revision;
    await editor.settled();
    expect(editor.pending).toBe(0);
    expect(await failed).toBe(false);
    expect(await ok).toBe(true);
    expect(editor.revision).toBe(before);
    expect(item("a").values[EST]).toEqual({ kind: "number", number: 2 });
  });

  it("edits the current copy of an item when handed one from before a refresh", async () => {
    const stale = item("b");
    project = makeProject(); // what a refresh does: every item is a new object
    expect(await editor.setValue(stale, field(STATUS), "done")).toBe(true);
    expect(item("b").values[STATUS]).toMatchObject({ optionId: "done" });
    await editor.archive(stale);
    expect(item("b").archived).toBe(true);
  });
});

describe("moveLocal", () => {
  it("ignores unknown anchors", () => {
    const p = makeProject();
    moveLocal(p, p.items[0], "missing");
    expect(p.items.map((i) => i.id)).toEqual(["a", "b", "c", "d", "e"]);
  });
});
