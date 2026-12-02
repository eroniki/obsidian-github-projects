import { TFile, type App } from "obsidian";
import type { Item } from "../model";
import { parseFrontmatter } from "../sync/vaultStore";
import { KEY, type Frontmatter } from "../sync/noteModel";
import { itemKey, mentionedKeys } from "./refs";
import { linkedNotes, MentionIndex, type ItemNoteInfo } from "./MentionIndex";

const CHANGE_DELAY_MS = 400;

export interface LinkedNote {
  file: TFile;
  /** "mention": the note names the item by URL or owner/repo#12; "link": it wikilinks the item's note. */
  via: "mention" | "link";
}

/**
 * Keeps the vault's links to project items up to date: which notes mention an item, which note is
 * an item's synced note, and which notes link to that note. Boards and the links pane read it.
 */
export class LinkIndex {
  readonly index = new MentionIndex();
  private reverse?: Map<string, Set<string>>;
  private readonly listeners = new Set<() => void>();
  private timer?: number;
  private ready = false;

  constructor(private readonly app: App) {}

  /** Index the whole vault once, then keep up with edits. */
  async build(): Promise<void> {
    this.index.clear();
    const files = this.app.vault.getMarkdownFiles();
    for (let i = 0; i < files.length; i += 50) {
      await Promise.all(files.slice(i, i + 50).map((f) => this.readFile(f)));
    }
    this.ready = true;
    this.reverse = undefined;
    this.emit();
  }

  get isReady(): boolean {
    return this.ready;
  }

  /** A note's text changed (metadataCache "changed" hands us its contents). */
  update(file: TFile, text: string): void {
    if (this.index.set(file.path, mentionedKeys(text), itemNoteInfo(parseFrontmatter(text)))) this.emit();
  }

  delete(path: string): void {
    this.reverse = undefined;
    if (this.index.remove(path)) this.emit();
  }

  rename(oldPath: string, newPath: string): void {
    this.reverse = undefined;
    this.index.rename(oldPath, newPath);
    this.emit();
  }

  /** Wikilinks were re-resolved somewhere in the vault. */
  linksResolved(): void {
    this.reverse = undefined;
    this.emit();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  unload(): void {
    if (this.timer) window.clearTimeout(this.timer);
    this.listeners.clear();
  }

  /** Notes linked to a project item, most recently edited first. */
  linkedNotes(item: Item): LinkedNote[] {
    const found = linkedNotes(this.index, { id: item.id, key: itemKey(item.repository, item.number) }, (p) => this.backlinks(p));
    return this.files(found);
  }

  /** Same, for an item known only by key or id (from a note). */
  linkedNotesFor(id: string | undefined, key: string | undefined): LinkedNote[] {
    return this.files(linkedNotes(this.index, { id, key }, (p) => this.backlinks(p)));
  }

  itemNote(id: string | undefined, key: string | undefined): TFile | undefined {
    const path = this.index.noteFor(id, key);
    const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
    return file instanceof TFile ? file : undefined;
  }

  itemNoteInfo(path: string): ItemNoteInfo | undefined {
    return this.index.itemNote(path);
  }

  /**
   * Items a note refers to: keys it mentions plus item notes it wikilinks to, without itself.
   * Each entry has a key and/or the item id of a linked item note.
   */
  itemsIn(path: string): { key?: string; id?: string }[] {
    const self = this.index.itemNote(path);
    const out = new Map<string, { key?: string; id?: string }>();
    for (const key of this.index.keysIn(path)) {
      if (key === self?.key) continue;
      const info = this.infoFor(key);
      out.set(key, { key, id: info?.id });
    }
    for (const dest of Object.keys(this.app.metadataCache.resolvedLinks[path] ?? {})) {
      const info = this.index.itemNote(dest);
      if (!info || dest === path) continue;
      const k = info.key ?? `id:${info.id}`;
      if (!out.has(k)) out.set(k, { key: info.key, id: info.id });
    }
    return [...out.values()];
  }

  private infoFor(key: string): ItemNoteInfo | undefined {
    const path = this.index.noteFor(undefined, key);
    return path ? this.index.itemNote(path) : undefined;
  }

  private files(found: { path: string; via: "mention" | "link" }[]): LinkedNote[] {
    const out: LinkedNote[] = [];
    for (const f of found) {
      const file = this.app.vault.getAbstractFileByPath(f.path);
      if (file instanceof TFile) out.push({ file, via: f.via });
    }
    return out.sort((a, b) => b.file.stat.mtime - a.file.stat.mtime);
  }

  /** Notes whose resolved wikilinks point at a path. Built once per change from Obsidian's link cache. */
  private backlinks(path: string): Iterable<string> {
    if (!this.reverse) {
      this.reverse = new Map();
      for (const [src, dests] of Object.entries(this.app.metadataCache.resolvedLinks)) {
        for (const dest of Object.keys(dests)) {
          let set = this.reverse.get(dest);
          if (!set) this.reverse.set(dest, (set = new Set()));
          set.add(src);
        }
      }
    }
    return this.reverse.get(path) ?? [];
  }

  private async readFile(file: TFile): Promise<void> {
    try {
      const text = await this.app.vault.cachedRead(file);
      this.index.set(file.path, mentionedKeys(text), itemNoteInfo(parseFrontmatter(text)));
    } catch {
      // A file that vanished or can't be read just isn't indexed.
    }
  }

  /** Tell listeners once a burst of changes has settled. */
  private emit(): void {
    if (!this.ready) return;
    this.reverse = undefined;
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      for (const fn of this.listeners) fn();
    }, CHANGE_DELAY_MS);
  }
}

/** Whether a note is a synced item note (PR sync writes ghp_id), and which item. */
export function itemNoteInfo(fm: Frontmatter): ItemNoteInfo | undefined {
  const id = fm[KEY.id];
  if (typeof id !== "string" || !id) return undefined;
  const repo = typeof fm[KEY.repo] === "string" ? (fm[KEY.repo] as string) : undefined;
  const number = typeof fm[KEY.number] === "number" ? (fm[KEY.number] as number) : Number(fm[KEY.number]) || undefined;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    id,
    key: itemKey(repo, number),
    projectUrl: str(fm[KEY.project]),
    title: str(fm[KEY.title]),
    state: str(fm[KEY.state]),
    status: str(fm.status),
  };
}
