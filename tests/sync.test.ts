import { beforeEach, describe, expect, it } from "vitest";
import type { FieldValueInput, ProjectApi } from "../src/github/client";
import type { Item, Project } from "../src/model";
import { ProjectEditor } from "../src/edit/ProjectEditor";
import { NoteSync, type NoteRecord, type NoteStore, type SnapshotStore } from "../src/sync/NoteSync";
import {
  fieldKeys,
  frontmatterFor,
  localChanges,
  mayHaveEdits,
  noteFileName,
  slug,
  snapshotOf,
  toRaw,
  type Frontmatter,
} from "../src/sync/noteModel";
import { EST, ITER, STATUS, makeProject } from "./fixtures";

const URL = "https://github.com/users/eroniki/projects/1";

class Api implements ProjectApi {
  calls: unknown[][] = [];
  refuse = false;
  private go(...c: unknown[]) {
    this.calls.push(c);
    if (this.refuse) return Promise.reject(new Error("nope"));
    return Promise.resolve();
  }
  setFieldValue(_p: string, i: string, f: string, v: FieldValueInput) {
    return this.go("set", i, f, v);
  }
  clearFieldValue(_p: string, i: string, f: string) {
    return this.go("clear", i, f);
  }
  async addDraft(): Promise<Item> {
    throw new Error("unused");
  }
  async addExisting(): Promise<Item> {
    throw new Error("unused");
  }
  archive(_p: string, i: string) {
    return this.go("archive", i);
  }
  unarchive(_p: string, i: string) {
    return this.go("unarchive", i);
  }
  move(_p: string, i: string, a: string | null) {
    return this.go("move", i, a);
  }
  setTitle(t: string, c: string, title: string) {
    return this.go("title", t, c, title);
  }
}

class MemoryStore implements NoteStore {
  notes = new Map<string, NoteRecord & { body: string }>();
  writes = 0;
  async list(folder: string) {
    return [...this.notes.values()].filter((n) => n.path.startsWith(folder + "/")).map((n) => ({ ...n, frontmatter: { ...n.frontmatter } }));
  }
  async create(folder: string, fileName: string, frontmatter: Frontmatter, body: string) {
    const path = `${folder}/${fileName}`;
    const rec = { path, basename: fileName.replace(/\.md$/, ""), frontmatter: { ...frontmatter }, body };
    this.notes.set(path, rec);
    this.writes++;
    return rec;
  }
  async update(path: string, fm: Frontmatter) {
    const n = this.notes.get(path)!;
    n.frontmatter = { ...n.frontmatter, ...fm };
    this.writes++;
  }
  byTitle(title: string) {
    return [...this.notes.values()].find((n) => n.frontmatter.title === title)!;
  }
}

class Snapshots implements SnapshotStore {
  data = new Map<string, Frontmatter>();
  get(u: string, i: string) {
    return this.data.get(`${u}|${i}`);
  }
  set(u: string, i: string, fm: Frontmatter) {
    this.data.set(`${u}|${i}`, { ...fm });
  }
  async save() {}
}

let project: Project;
let api: Api;
let store: MemoryStore;
let sync: NoteSync;
let failures: string[];
let target: { url: string; project: Project; editor: ProjectEditor };

beforeEach(() => {
  project = makeProject();
  project.items.forEach((i) => (i.contentId = `C_${i.id}`));
  api = new Api();
  store = new MemoryStore();
  failures = [];
  sync = new NoteSync(store, new Snapshots());
  const editor = new ProjectEditor(api, () => project, { changed: () => {}, failed: (m) => failures.push(m) });
  target = { url: URL, project, editor };
});

describe("noteModel", () => {
  it("makes Dataview-friendly keys and avoids reserved ones", () => {
    expect(slug("Due date")).toBe("due_date");
    expect(slug("Priorité!")).toBe("priorite");
    project.fields.push({ id: "F_X", name: "State", dataType: "TEXT" });
    expect([...fieldKeys(project).keys()]).toEqual(["status", "sprint", "estimate", "due_date", "field_state"]);
  });

  it("writes every managed key", () => {
    const fm = frontmatterFor(project, project.items[0], URL);
    expect(fm).toEqual({
      title: "Fix login bug",
      type: "issue",
      state: "open",
      repo: "eroniki/app",
      number: 1,
      github_url: null,
      assignees: ["eroniki"],
      labels: ["bug"],
      milestone: null,
      status: "In Progress",
      sprint: "Sprint 2",
      estimate: 3,
      due_date: "2026-12-05",
      archived: false,
      ghp_id: "a",
      ghp_project: URL,
    });
  });

  it("detects only what the user changed", () => {
    const item = project.items[0];
    const snap = frontmatterFor(project, item, URL);
    const fm = { ...snap, status: "done", estimate: "5", state: "closed", labels: ["x"] };
    const { changes, errors } = localChanges(project, item, fm, snap);
    expect(errors).toEqual([]);
    expect(changes.map((c) => (c.kind === "field" ? [c.field.id, c.raw] : c.title))).toEqual([
      [STATUS, "done"],
      [EST, "5"],
    ]);
  });

  it("reports values it can't map", () => {
    const status = project.fields.find((f) => f.id === STATUS)!;
    expect(toRaw(status, "Blocked")).toEqual({ error: '"Blocked" is not one of Todo, In Progress, Done' });
    expect(toRaw(status, ["Todo"])).toBe("todo");
    expect(toRaw(status, { name: "Todo" })).toEqual({ error: "expected a plain value" });
    expect(toRaw(project.fields.find((f) => f.id === ITER)!, "sprint 3")).toBe("i3");
    expect(toRaw(project.fields.find((f) => f.id === EST)!, null)).toBe("");
  });

  it("picks unique file names", () => {
    const item = project.items[0];
    expect(noteFileName(item, new Set())).toBe("Fix login bug.md");
    expect(noteFileName(item, new Set(["fix login bug"]))).toBe("Fix login bug (app#1).md");
    expect(noteFileName({ ...item, title: 'a/b: "c"?' }, new Set())).toBe("a b c.md");
  });

  it("never names a note like a hidden file", () => {
    const item = project.items[0];
    expect(noteFileName({ ...item, title: ".gitignore cleanup" }, new Set())).toBe("gitignore cleanup.md");
    expect(noteFileName({ ...item, title: " .. " }, new Set())).toBe("Untitled.md");
  });

  it("remembers only what can be sent back, and spots edits without the project", () => {
    const item = project.items[0];
    const fm = frontmatterFor(project, item, URL, { tagPrefix: "gh" });
    const snap = snapshotOf(project, fm);
    expect(Object.keys(snap).sort()).toEqual(["title", ...fieldKeys(project).keys()].sort());
    expect(mayHaveEdits(fm, snap)).toBe(false);
    expect(mayHaveEdits({ ...fm, tags: ["mine"], labels: ["x"], extra: 1 }, snap)).toBe(false);
    expect(mayHaveEdits({ ...fm, title: "New" }, snap)).toBe(true);
    expect(mayHaveEdits({ ...fm, status: "Done" }, snap)).toBe(true);
    expect(mayHaveEdits(fm, undefined)).toBe(false);
    // Snapshots written before this (the whole frontmatter) still work.
    expect(mayHaveEdits({ ...fm, labels: ["x"] }, fm)).toBe(false);
    expect(mayHaveEdits({ ...fm, status: "Done" }, fm)).toBe(true);
  });
});

describe("NoteSync", () => {
  it("creates a note per live item and skips archived ones", async () => {
    const r = await sync.syncAll(target, "GH");
    expect(r).toEqual({ created: 4, updated: 0, pushed: 0, errors: [] });
    expect([...store.notes.keys()].sort()).toEqual([
      "GH/Fix login bug.md",
      "GH/Idea dark mode.md",
      "GH/Ship v1.md",
      "GH/Write docs.md",
    ]);
    expect(api.calls).toEqual([]);
  });

  it("reports a note it can't write and still syncs the rest", async () => {
    const create = store.create.bind(store);
    store.create = async (folder, fileName, fm, body) => {
      if (fileName === "Ship v1.md") throw new Error("disk says no");
      return create(folder, fileName, fm, body);
    };
    const r = await sync.syncAll(target, "GH");
    expect(r.created).toBe(3);
    expect(r.errors).toEqual(["Ship v1: disk says no"]);
    store.create = create;
    expect((await sync.syncAll(target, "GH")).created).toBe(1);
  });

  it("is a no-op the second time", async () => {
    await sync.syncAll(target, "GH");
    const writes = store.writes;
    expect(await sync.syncAll(target, "GH")).toEqual({ created: 0, updated: 0, pushed: 0, errors: [] });
    expect(store.writes).toBe(writes);
  });

  it("pushes note edits to GitHub and normalizes the note", async () => {
    await sync.syncAll(target, "GH");
    const note = store.byTitle("Write docs");
    note.frontmatter.status = "in progress";
    note.frontmatter.title = "Write the docs";
    const r = await sync.push(target, note);
    expect(r).toEqual({ pushed: 2, errors: [] });
    expect(api.calls).toEqual([
      ["title", "ISSUE", "C_b", "Write the docs"],
      ["set", "b", STATUS, { singleSelectOptionId: "doing" }],
    ]);
    expect(note.frontmatter.status).toBe("In Progress");
    expect(project.items[1].title).toBe("Write the docs");
  });

  it("pulls GitHub changes without pushing them back", async () => {
    await sync.syncAll(target, "GH");
    project.items[0].values[STATUS] = { kind: "singleSelect", optionId: "done", name: "Done" };
    const r = await sync.syncAll(target, "GH");
    expect(r.updated).toBe(1);
    expect(api.calls).toEqual([]);
    expect(store.byTitle("Fix login bug").frontmatter.status).toBe("Done");
  });

  it("sends local edits before pulling, so they win over a stale copy", async () => {
    await sync.syncAll(target, "GH");
    store.byTitle("Fix login bug").frontmatter.estimate = 8;
    await sync.syncAll(target, "GH");
    expect(api.calls).toEqual([["set", "a", EST, { number: 8 }]]);
    expect(store.byTitle("Fix login bug").frontmatter.estimate).toBe(8);
  });

  it("reverts the note and reports when a value can't be used or GitHub refuses", async () => {
    await sync.syncAll(target, "GH");
    const note = store.byTitle("Write docs");
    note.frontmatter.status = "Blocked";
    const r = await sync.push(target, note);
    expect(r.errors).toEqual(['Write docs: status: "Blocked" is not one of Todo, In Progress, Done']);
    expect(note.frontmatter.status).toBe("Todo");

    api.refuse = true;
    note.frontmatter.estimate = 99;
    await sync.push(target, note);
    expect(failures).toEqual(["nope"]);
    expect(note.frontmatter.estimate).toBe(1);
  });

  it("marks notes of items that left the project, and keeps user keys", async () => {
    await sync.syncAll(target, "GH");
    store.byTitle("Ship v1").frontmatter.my_notes = "keep me";
    project.items = project.items.filter((i) => i.id !== "c");
    await sync.syncAll(target, "GH");
    const note = store.byTitle("Ship v1");
    expect(note.frontmatter.archived).toBe(true);
    expect(note.frontmatter.my_notes).toBe("keep me");
  });

  it("ignores notes from another project and notes it never synced", async () => {
    await store.create("GH", "Other.md", { ghp_id: "a", ghp_project: "https://github.com/orgs/x/projects/2", status: "Done" }, "");
    const r = await sync.syncAll(target, "GH");
    expect(r.created).toBe(4);
    expect(api.calls).toEqual([]);
    expect(store.notes.get("GH/Other.md")!.frontmatter.status).toBe("Done");
  });
});
