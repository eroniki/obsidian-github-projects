import type { ProjectEditor } from "../edit/ProjectEditor";
import type { Item, Project } from "../model";
import {
  KEY,
  frontmatterFor,
  localChanges,
  noteBody,
  noteFileName,
  sameFrontmatter,
  snapshotOf,
  type Frontmatter,
} from "./noteModel";
import { refText, wikilink, type RefWriter } from "./graphFields";
import { itemKey } from "../links/refs";

export interface NoteRecord {
  path: string;
  /** File name without folder or extension, for clash checks. */
  basename: string;
  frontmatter: Frontmatter;
}

/** The vault operations sync needs; Obsidian implements them, tests fake them. */
export interface NoteStore {
  list(folder: string): Promise<NoteRecord[]>;
  create(folder: string, fileName: string, frontmatter: Frontmatter, body: string): Promise<NoteRecord>;
  /** Set these keys, keeping every other key and the body as they are. */
  update(path: string, frontmatter: Frontmatter): Promise<void>;
}

/** Last frontmatter written for each item, so user edits can be told apart from GitHub changes. */
export interface SnapshotStore {
  get(projectUrl: string, itemId: string): Frontmatter | undefined;
  set(projectUrl: string, itemId: string, fm: Frontmatter): void;
  save(): Promise<void>;
}

export interface SyncTarget {
  url: string;
  project: Project;
  editor: ProjectEditor;
}

export interface SyncReport {
  created: number;
  updated: number;
  pushed: number;
  errors: string[];
}

export interface NoteSyncOptions {
  /** Prefix for field-value tags; empty leaves the tags property alone. */
  tagPrefix?: string;
  /** Path of the note for "owner/repo#12" outside this project's folder (another synced project), if any. */
  notePathFor?: (key: string) => string | undefined;
}

/** Keeps one note per project item in a folder, in both directions. */
export class NoteSync {
  constructor(
    private readonly store: NoteStore,
    private readonly snapshots: SnapshotStore,
    private readonly options: () => NoteSyncOptions = () => ({}),
  ) {}

  /**
   * Full sync: send note edits to GitHub first (so they aren't overwritten), then write
   * GitHub's current values into every note, creating notes for new items.
   */
  async syncAll(target: SyncTarget, folder: string): Promise<SyncReport> {
    const report: SyncReport = { created: 0, updated: 0, pushed: 0, errors: [] };
    const notes = await this.store.list(folder);
    const byId = new Map<string, NoteRecord>();
    for (const n of notes) {
      const id = n.frontmatter[KEY.id];
      const project = n.frontmatter[KEY.project];
      if (typeof id !== "string" || (project !== undefined && project !== target.url)) continue;
      if (!byId.has(id)) byId.set(id, n);
    }

    for (const note of byId.values()) {
      const r = await this.push(target, note);
      report.pushed += r.pushed;
      report.errors.push(...r.errors);
    }
    await target.editor.settled();

    // Decide every item's note first, so notes can link to each other (parent, blocked by, …).
    const taken = new Set(notes.map((n) => n.basename.toLowerCase()));
    const live = new Set<string>();
    const planned: { item: Item; note?: NoteRecord; path: string; fileName?: string }[] = [];
    const pathByKey = new Map<string, string>();
    for (const item of target.project.items) {
      live.add(item.id);
      const note = byId.get(item.id);
      if (!note && item.archived) continue; // don't create notes for archived items
      let path = note?.path;
      let fileName: string | undefined;
      if (!path) {
        fileName = noteFileName(item, taken);
        taken.add(fileName.replace(/\.md$/, "").toLowerCase());
        path = `${folder}/${fileName}`;
      }
      planned.push({ item, note, path, fileName });
      const key = itemKey(item.repository, item.number);
      if (key) pathByKey.set(key, path);
    }

    const { tagPrefix, notePathFor } = this.options();
    const writeRef: RefWriter = (ref) => {
      const key = itemKey(ref.repository, ref.number);
      const path = key ? (pathByKey.get(key) ?? notePathFor?.(key)) : undefined;
      return path ? wikilink(path) : refText(ref);
    };

    // One note that can't be written (a name the file system refuses, a locked file) is reported
    // and skipped; the rest still sync.
    const failed = (what: string, e: unknown) => report.errors.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    for (const { item, note, fileName } of planned) {
      const fm = frontmatterFor(target.project, item, target.url, { tagPrefix, existingTags: note?.frontmatter.tags, writeRef });
      try {
        if (note) {
          if (!sameFrontmatter(note.frontmatter, fm)) {
            await this.store.update(note.path, fm);
            report.updated++;
          }
        } else if (fileName) {
          await this.store.create(folder, fileName, fm, noteBody(item));
          report.created++;
        }
      } catch (e) {
        failed(note?.basename ?? item.title, e);
        continue;
      }
      this.snapshots.set(target.url, item.id, snapshotOf(target.project, fm));
    }

    // Items deleted from the project: keep the note (it may hold the user's writing) but mark it.
    for (const [id, note] of byId) {
      if (!live.has(id) && note.frontmatter[KEY.archived] !== true) {
        try {
          await this.store.update(note.path, { [KEY.archived]: true });
          report.updated++;
        } catch (e) {
          failed(note.basename, e);
        }
      }
    }
    await this.snapshots.save();
    return report;
  }

  /** Send one note's edits to GitHub, then rewrite its frontmatter from the item (normalizing what was typed). */
  async push(target: SyncTarget, note: NoteRecord): Promise<{ pushed: number; errors: string[] }> {
    const id = note.frontmatter[KEY.id];
    const item = typeof id === "string" ? target.project.items.find((i) => i.id === id) : undefined;
    if (!item) return { pushed: 0, errors: [] };
    const snapshot = this.snapshots.get(target.url, item.id);
    if (!snapshot) return { pushed: 0, errors: [] }; // never synced: nothing to compare against

    const { changes, errors } = localChanges(target.project, item, note.frontmatter, snapshot);
    const named = errors.map((e) => `${note.basename}: ${e}`);
    if (!changes.length && !errors.length) return { pushed: 0, errors: [] };

    const results = await Promise.all(
      changes.map((c) =>
        c.kind === "title" ? target.editor.setTitle(item, c.title) : target.editor.setValue(item, c.field, c.raw),
      ),
    );
    await target.editor.settled();

    // Whatever happened (success, refusal, or a value we couldn't read), make the note show the item's
    // real state again, and remember it as the new baseline.
    const current: Item = target.project.items.find((i) => i.id === item.id) ?? item;
    // Relations can't change from a field edit, so they're left as they are; tags follow the new values.
    const fm = frontmatterFor(target.project, current, target.url, {
      tagPrefix: this.options().tagPrefix,
      existingTags: note.frontmatter.tags,
    });
    this.snapshots.set(target.url, item.id, snapshotOf(target.project, fm));
    await this.store.update(note.path, fm);
    await this.snapshots.save();
    return { pushed: results.filter(Boolean).length, errors: named };
  }
}
