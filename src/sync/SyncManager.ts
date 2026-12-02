import { Notice, normalizePath, TFile } from "obsidian";
import type GitHubProjectsPlugin from "../main";
import { ProjectEditor } from "../edit/ProjectEditor";
import type { Project } from "../model";
import { parseProjectUrl } from "../github/projectUrl";
import { NoteSync, type SnapshotStore, type SyncReport, type SyncTarget } from "./NoteSync";
import { KEY, mayHaveEdits, same, type Frontmatter } from "./noteModel";
import { readNote, VaultNoteStore } from "./vaultStore";
import { normalizePrefix } from "./graphFields";

const PUSH_DELAY_MS = 1500;
const SYNC_DELAY_MS = 2000;
const CACHE_MS = 5 * 60_000;

/** Glue between the sync engine and Obsidian: timers, the open boards, notices and settings. */
export class SyncManager {
  private readonly engine: NoteSync;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly timers = new Map<string, number>();
  private readonly cache = new Map<string, { target: SyncTarget; at: number }>();

  constructor(private readonly plugin: GitHubProjectsPlugin) {
    // Plugin data is only rewritten when a snapshot really changed, so a sync that finds nothing
    // new leaves data.json alone (it is often under git or a sync service).
    let dirty = false;
    const snapshots: SnapshotStore = {
      get: (url, id) => plugin.settings.syncState[url]?.[id],
      set: (url, id, fm) => {
        const state = (plugin.settings.syncState[url] ??= {});
        if (state[id] && same(state[id], fm)) return;
        state[id] = fm;
        dirty = true;
      },
      save: async () => {
        if (!dirty) return;
        dirty = false;
        await plugin.saveData(plugin.settings);
      },
    };
    this.engine = new NoteSync(new VaultNoteStore(plugin.app), snapshots, () => ({
      tagPrefix: normalizePrefix(plugin.settings.tagPrefix),
      notePathFor: (key) => plugin.links.itemNote(undefined, key)?.path,
    }));
  }

  folderFor(url: string): string | undefined {
    const folder = this.plugin.settings.projects.find((p) => p.url === url)?.notesFolder?.trim();
    return folder ? normalizePath(folder) : undefined;
  }

  /** Full sync of one project, now. */
  syncProject(url: string, quiet = false): Promise<SyncReport | undefined> {
    const folder = this.folderFor(url);
    if (!folder) return Promise.resolve(undefined);
    return this.exclusive(url, async () => {
      try {
        const report = await this.engine.syncAll(await this.target(url, true), folder);
        this.afterWrite(url);
        if (report.errors.length) new Notice(`GitHub Projects: some notes weren't synced:\n${report.errors.join("\n")}`, 10000);
        else if (!quiet) {
          new Notice(`GitHub Projects: notes synced (${report.created} new, ${report.updated} updated, ${report.pushed} sent to GitHub).`);
        }
        return report;
      } catch (e) {
        new Notice(`GitHub Projects: note sync failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
        return undefined;
      }
    });
  }

  /** Sync a little later, coalescing bursts (board loads and edits call this). */
  schedule(url: string): void {
    if (!this.folderFor(url)) return;
    this.debounce(`sync:${url}`, SYNC_DELAY_MS, () => void this.syncProject(url, true));
  }

  /** A note changed: if it belongs to a synced project, send its edits to GitHub. */
  noteChanged(file: TFile): void {
    const url = this.projectForPath(file.path);
    if (!url) return;
    this.debounce(`push:${file.path}`, PUSH_DELAY_MS, () =>
      void this.exclusive(url, async () => {
        const current = this.plugin.app.vault.getAbstractFileByPath(file.path);
        if (!(current instanceof TFile)) return;
        const note = await readNote(this.plugin.app, current);
        const project = note.frontmatter[KEY.project];
        const id = note.frontmatter[KEY.id];
        if (typeof id !== "string" || (project !== undefined && project !== url)) return;
        // Most changes are writing in the note's body: don't load the project from GitHub for those.
        if (!mayHaveEdits(note.frontmatter, this.plugin.settings.syncState[url]?.[id])) return;
        try {
          const result = await this.engine.push(await this.target(url, false), note);
          if (result.errors.length) new Notice(`GitHub Projects: ${result.errors.join("\n")}`, 10000);
          if (result.pushed) this.afterWrite(url);
        } catch (e) {
          new Notice(`GitHub Projects: couldn't send note changes: ${e instanceof Error ? e.message : String(e)}`, 10000);
        }
      }),
    );
  }

  /** Projects loaded for note sync (boards that aren't open), for looking items up. */
  loadedProjects(): { url: string; project: Project }[] {
    return [...this.cache.values()].map((c) => ({ url: c.target.url, project: c.target.project }));
  }

  syncAllProjects(): void {
    const urls = this.plugin.settings.projects.filter((p) => p.notesFolder?.trim()).map((p) => p.url);
    if (!urls.length) {
      new Notice("Set a notes folder for a project in Settings → GitHub Projects first.");
      return;
    }
    for (const url of urls) void this.syncProject(url);
  }

  unload(): void {
    for (const t of this.timers.values()) window.clearTimeout(t);
    this.timers.clear();
  }

  private projectForPath(path: string): string | undefined {
    for (const p of this.plugin.settings.projects) {
      const folder = this.folderFor(p.url);
      if (folder && path.startsWith(folder + "/")) return p.url;
    }
    return undefined;
  }

  /** Prefer an open board's live project and editor, so the board and notes stay in step. */
  private async target(url: string, fresh: boolean): Promise<SyncTarget> {
    const view = this.plugin.projectViews().find((v) => v.projectUrl === url && v.currentProject);
    if (view?.currentProject) return { url, project: view.currentProject, editor: view.editor };

    const cached = this.cache.get(url);
    if (cached && !fresh && Date.now() - cached.at < CACHE_MS) return cached.target;
    if (cached) await cached.target.editor.settled();

    const ref = parseProjectUrl(url);
    if (!ref) throw new Error(`Not a GitHub project URL: ${url}`);
    const { project } = await this.plugin.client().loadProject(ref);
    const entry = { target: { url, project } as SyncTarget, at: Date.now() };
    entry.target.editor = new ProjectEditor(this.plugin.api(), () => entry.target.project, {
      changed: () => undefined,
      failed: (message) => new Notice(`GitHub didn't accept a note change: ${message}`, 8000),
    });
    this.cache.set(url, entry);
    await this.plugin.rememberTitle(url, project.title);
    this.plugin.projectUpdated(url, project);
    return entry.target;
  }

  private afterWrite(url: string): void {
    for (const v of this.plugin.projectViews()) if (v.projectUrl === url) v.refresh();
  }

  /** One sync or push per project at a time. */
  private exclusive<T>(url: string, work: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(url) ?? Promise.resolve();
    const next = prev.then(work, work);
    this.queues.set(
      url,
      next.catch(() => undefined),
    );
    return next;
  }

  private debounce(key: string, ms: number, fn: () => void): void {
    const old = this.timers.get(key);
    if (old) window.clearTimeout(old);
    this.timers.set(
      key,
      window.setTimeout(() => {
        this.timers.delete(key);
        fn();
      }, ms),
    );
  }
}

export type SyncState = Record<string, Record<string, Frontmatter>>;
