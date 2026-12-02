import { ItemView, setIcon, TFile, type WorkspaceLeaf } from "obsidian";
import type GitHubProjectsPlugin from "../main";
import type { Item, Project } from "../model";
import { stateClass, stateIcon } from "../ui/ProjectView";
import type { LinkedNote } from "./LinkIndex";
import type { ItemNoteInfo } from "./MentionIndex";
import { findRefs, lineAt, shortLabel } from "./refs";
import { hoverPreview, openNote } from "./linksUi";

export const VIEW_TYPE_LINKS = "github-projects-links";

/**
 * Sidebar pane that follows the open note, like Obsidian's Backlinks pane but for project items:
 * on an item note, every note that mentions the item (URLs and owner/repo#12 included, which
 * Obsidian's own backlinks miss); on any note, the items it mentions with their live status.
 */
export class LinksView extends ItemView {
  private file: TFile | null = null;
  private renderId = 0;
  hoverPopover = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: GitHubProjectsPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_LINKS;
  }

  getDisplayText(): string {
    return "GitHub links";
  }

  getIcon(): string {
    return "github";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("ghp-links-pane");
    this.registerEvent(this.app.workspace.on("file-open", (file) => this.show(file)));
    this.register(this.plugin.links.onChange(() => this.refresh()));
    this.show(this.app.workspace.getActiveFile());
  }

  /** Redraw for the same note (links or project data changed). */
  refresh(): void {
    void this.render();
  }

  private show(file: TFile | null): void {
    // Opening something that isn't a note (a board, a PDF) keeps the last note's links on screen.
    if (file && file.extension !== "md") return;
    this.file = file;
    void this.render();
  }

  private async render(): Promise<void> {
    const id = ++this.renderId;
    const root = this.contentEl;
    const file = this.file;
    const links = this.plugin.links;

    const el = createDiv();
    if (!file) {
      el.createDiv({ cls: "ghp-empty", text: "Open a note to see its GitHub links." });
    } else if (!links.isReady) {
      el.createDiv({ cls: "ghp-empty", text: "Indexing notes…" });
    } else {
      const info = links.itemNoteInfo(file.path);
      if (info) await this.renderItemNote(el, file, info);
      this.renderItemsIn(el, file, !!info);
    }
    if (id !== this.renderId) return; // a newer render started while this one read files
    root.empty();
    root.appendChild(el);
  }

  /** On an item's note: the item, then every note that mentions or links to it. */
  private async renderItemNote(el: HTMLElement, file: TFile, info: ItemNoteInfo): Promise<void> {
    const found = this.plugin.findItem(info.key, info.id);
    const head = el.createDiv({ cls: "ghp-links-item" });
    this.itemRow(head, info.key, info.id, found, info, false);

    const notes = this.plugin.links.linkedNotesFor(info.id, info.key);
    const section = el.createDiv({ cls: "ghp-links-section" });
    section.createDiv({ cls: "ghp-links-heading", text: `Mentioned in (${notes.length})` });
    if (!notes.length) {
      section.createDiv({
        cls: "ghp-muted ghp-links-hint",
        text: info.key
          ? `No other note mentions ${info.key} yet. A GitHub link, ${info.key} or [[${file.basename}]] in any note will show up here.`
          : `No other note links to this item yet. [[${file.basename}]] in any note will show up here.`,
      });
      return;
    }
    const contexts = await Promise.all(notes.map((n) => this.context(n, info.key, file)));
    notes.forEach((n, i) => this.noteRow(section, n, contexts[i]));
  }

  /** Items this note mentions (by URL, owner/repo#12 or a link to their note). */
  private renderItemsIn(el: HTMLElement, file: TFile, isItemNote: boolean): void {
    const items = this.plugin.links.itemsIn(file.path);
    if (!items.length && isItemNote) return;
    const section = el.createDiv({ cls: "ghp-links-section" });
    section.createDiv({ cls: "ghp-links-heading", text: `Items in this note (${items.length})` });
    if (!items.length) {
      section.createDiv({
        cls: "ghp-muted ghp-links-hint",
        text: "Paste a GitHub issue or PR link, write owner/repo#12, or link an item's note, and the item shows up here.",
      });
      return;
    }
    for (const ref of items) {
      const info = this.plugin.links.itemNoteInfo(this.plugin.links.itemNote(ref.id, ref.key)?.path ?? "");
      this.itemRow(section, ref.key, ref.id, this.plugin.findItem(ref.key, ref.id), info, true);
    }
  }

  private itemRow(
    parent: HTMLElement,
    key: string | undefined,
    id: string | undefined,
    found: { item: Item; project: Project; url: string } | undefined,
    info: ItemNoteInfo | undefined,
    clickable: boolean,
  ): void {
    const item = found?.item;
    const row = parent.createDiv({ cls: "ghp-links-row" });
    const icon = row.createSpan({ cls: `ghp-state ${item ? stateClass(item) : `is-${info?.state ?? "unknown"}`}` });
    setIcon(icon, item ? stateIcon(item) : info?.state === "closed" ? "check-circle" : "circle-dot");

    const main = row.createDiv({ cls: "ghp-links-main" });
    const title = item?.title ?? info?.title ?? (key ? shortLabel(key) : "Item");
    const note = this.plugin.links.itemNote(id, key);
    const titleEl = main.createEl("a", { cls: "ghp-links-title", text: title, href: note?.path ?? itemUrl(item, key) ?? "#" });
    if (clickable) {
      titleEl.onclick = (e) => {
        e.preventDefault();
        if (note) openNote(this.app, note, e);
        else if (found && this.plugin.editItem(found.url, found.item.id)) return;
        else if (itemUrl(item, key)) window.open(itemUrl(item, key));
      };
      if (note) titleEl.onmouseover = (e) => hoverPreview(this.app, e, titleEl, note, this);
    } else {
      titleEl.onclick = (e) => {
        e.preventDefault();
        if (found && this.plugin.editItem(found.url, found.item.id)) return;
        if (itemUrl(item, key)) window.open(itemUrl(item, key));
      };
    }

    const meta = main.createDiv({ cls: "ghp-links-meta ghp-muted" });
    const bits: string[] = [];
    if (key) bits.push(shortLabel(key));
    const status = (found && statusOf(found.project, found.item)) ?? info?.status;
    if (status) bits.push(status);
    if (found) bits.push(found.project.title);
    else if (!info && key) bits.push("not in a loaded project");
    meta.setText(bits.join(" · "));

    const actions = row.createDiv({ cls: "ghp-links-actions" });
    const gh = itemUrl(item, key);
    if (gh) {
      const b = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Open on GitHub" } });
      setIcon(b, "external-link");
      b.onclick = () => window.open(gh);
    }
    const projectUrl = found?.url ?? info?.projectUrl;
    if (projectUrl) {
      const b = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Show on board" } });
      setIcon(b, "kanban-square");
      b.onclick = () => void this.plugin.openProject(projectUrl);
    }
  }

  private noteRow(parent: HTMLElement, n: LinkedNote, context: string | undefined): void {
    const row = parent.createDiv({ cls: "ghp-links-note" });
    const head = row.createDiv({ cls: "ghp-links-note-head" });
    setIcon(head.createSpan({ cls: "ghp-note-icon" }), n.via === "link" ? "link" : "file-text");
    const a = head.createEl("a", { cls: "internal-link", text: n.file.basename, href: n.file.path });
    a.onclick = (e) => {
      e.preventDefault();
      openNote(this.app, n.file, e);
    };
    a.onmouseover = (e) => hoverPreview(this.app, e, a, n.file, this);
    if (context) row.createDiv({ cls: "ghp-links-context", text: context });
  }

  /** The line of a note where it mentions the item, like Obsidian's backlinks show. */
  private async context(n: LinkedNote, key: string | undefined, itemNote: TFile): Promise<string | undefined> {
    try {
      const text = await this.app.vault.cachedRead(n.file);
      if (n.via === "mention" && key) {
        const ref = findRefs(text).find((r) => r.key === key);
        return ref ? lineAt(text, ref.start) : undefined;
      }
      const link = this.app.metadataCache
        .getFileCache(n.file)
        ?.links?.find((l) => this.app.metadataCache.getFirstLinkpathDest(l.link.split("#")[0], n.file.path)?.path === itemNote.path);
      return link ? lineAt(text, link.position.start.offset) : undefined;
    } catch {
      return undefined;
    }
  }
}

/** The item's "Status" (or first single-select field) value, for a one-word summary. */
export function statusOf(project: Project, item: Item): string | undefined {
  const fields = project.fields.filter((f) => f.dataType === "SINGLE_SELECT");
  const field = fields.find((f) => f.name.toLowerCase() === "status") ?? fields[0];
  const v = field && item.values[field.id];
  return v?.kind === "singleSelect" ? v.name : undefined;
}

function itemUrl(item: Item | undefined, key: string | undefined): string | undefined {
  if (item?.url) return item.url;
  if (!key) return undefined;
  const [repo, n] = key.split("#");
  // GitHub redirects /issues/N to the pull request when N is one.
  return `https://github.com/${repo}/issues/${n}`;
}
