import { ItemView, Menu, Notice, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type GitHubProjectsPlugin from "../main";
import type { Field, Item, Project, View } from "../model";
import { parseProjectUrl } from "../github/projectUrl";
import { applyView, boardColumnField, fieldById, groupItems, visibleFields, type Group } from "../views/layout";
import { clampRefreshMinutes } from "../settings";
import { itemKey } from "../links/refs";
import { linksBadge, openNote } from "../links/linksUi";
import { displayValue, isEmpty, localIsoDate } from "../views/values";
import { ProjectEditor, type GroupTarget } from "../edit/ProjectEditor";
import { isEditable, rawForGroupKey } from "../edit/fieldInput";
import { createFieldControl } from "./controls";
import { AddItemModal, ItemModal } from "./modals";
import { githubCanvas } from "../canvas/fromGitHub";
import type { CanvasBoard } from "../canvas/boardCanvas";

export const VIEW_TYPE_PROJECT = "github-project-view";

/** One canvas per project view. */
const canvasKey = (url: string, view: View) => `${url}#${view.number}`;

/** Marks a drag as one of our cards, so a file or text dragged over a column is not taken for one. */
const DRAG_TYPE = "application/x-github-projects-item";
/** How many times a refresh is retried when edits keep starting while it loads. */
const MAX_LOAD_ATTEMPTS = 3;

interface State {
  url?: string;
  viewNumber?: number;
}

export class ProjectView extends ItemView {
  private url = "";
  private viewNumber?: number;
  private project?: Project;
  private viewer = "";
  private error?: string;
  private loading = false;
  private inFlight?: Promise<void>;
  private quickFilter = "";
  private refreshTimer?: number;
  private renderQueued = false;
  private drag?: { item: Item; laneKey: string };
  private stopLinks?: () => void;
  readonly editor: ProjectEditor;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: GitHubProjectsPlugin) {
    super(leaf);
    this.editor = new ProjectEditor(this.plugin.api(), () => this.project, {
      changed: () => {
        this.queueRender();
        this.plugin.sync.schedule(this.url);
        if (this.project) this.plugin.projectUpdated(this.url, this.project);
      },
      failed: (message, fromGitHub) => {
        new Notice(fromGitHub ? `GitHub didn't accept the change: ${message}` : message, 8000);
        // A multi-step write may have half-applied on GitHub; reload to show the truth.
        if (fromGitHub) void this.reload();
      },
    });
  }

  get projectUrl(): string {
    return this.url;
  }

  get currentProject(): Project | undefined {
    return this.project;
  }

  /** Redraw after something outside the view (note sync) changed the project. */
  refresh(): void {
    this.queueRender();
  }

  /** Coalesce bursts of edits into one re-render per frame. */
  private queueRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    window.requestAnimationFrame(() => {
      this.renderQueued = false;
      // Rebuilding mid-drag would remove the card being dragged; dragend renders instead.
      if (this.drag) return;
      this.render(true);
    });
  }

  /** True while the user is in the middle of something a rebuild of the view would interrupt. */
  private busy(): boolean {
    return this.editor.pending > 0 || !!this.drag || !!this.contentEl.querySelector(".is-editing");
  }

  getViewType(): string {
    return VIEW_TYPE_PROJECT;
  }

  getDisplayText(): string {
    return this.project?.title ?? "GitHub project";
  }

  getIcon(): string {
    return "kanban-square";
  }

  getState(): Record<string, unknown> {
    return { url: this.url, viewNumber: this.viewNumber };
  }

  async setState(state: State, result: ViewStateResult): Promise<void> {
    const changed = state.url !== this.url;
    this.url = state.url ?? "";
    const ref = parseProjectUrl(this.url);
    this.viewNumber = state.viewNumber ?? ref?.view ?? this.viewNumber;
    await super.setState(state, result);
    if (changed) {
      this.project = undefined;
      this.error = undefined;
    }
    if (changed) await this.reload();
    else this.render();
  }

  async onOpen(): Promise<void> {
    this.render();
    this.scheduleRefresh();
    // Linked-note badges follow edits anywhere in the vault.
    this.stopLinks = this.plugin.links.onChange(() => {
      if (this.project && !this.busy()) this.queueRender();
    });
  }

  async onClose(): Promise<void> {
    if (this.refreshTimer) window.clearInterval(this.refreshTimer);
    this.stopLinks?.();
  }

  scheduleRefresh(): void {
    if (this.refreshTimer) window.clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    const minutes = clampRefreshMinutes(this.plugin.settings.refreshMinutes);
    if (minutes > 0) {
      // Cleared in onClose and whenever the setting changes.
      this.refreshTimer = window.setInterval(() => {
        // Don't overwrite edits on their way to GitHub, or rebuild under a drag or an open cell editor.
        if (!this.busy()) void this.reload();
      }, minutes * 60_000);
    }
  }

  /** Load the project from GitHub. Calls made while a load is running share that load. */
  reload(): Promise<void> {
    this.inFlight ??= (async () => {
      let url: string;
      do {
        url = this.url;
        await this.fetchProject(url);
      } while (url !== this.url); // the tab was pointed at another project meanwhile
    })().finally(() => (this.inFlight = undefined));
    return this.inFlight;
  }

  private async fetchProject(url: string): Promise<void> {
    const ref = parseProjectUrl(url);
    if (!ref) {
      this.error = this.url ? `Not a GitHub project URL: ${this.url}` : "No project selected.";
      this.render();
      return;
    }
    this.loading = true;
    // A board that is already on screen stays put while it refreshes; only the button spins.
    const refreshButton = this.project ? this.contentEl.querySelector(".ghp-refresh") : null;
    if (refreshButton) refreshButton.addClass("ghp-spinning");
    else this.render();
    try {
      // A load that overlaps a write can return the project from before that write, and showing it
      // would make the edit jump back. Wait for writes to finish, and load again if one started meanwhile.
      let loaded;
      for (let attempt = 1; ; attempt++) {
        await this.editor.settled();
        const revision = this.editor.revision;
        loaded = await this.plugin.client().loadProject(ref);
        if (this.editor.revision === revision || attempt >= MAX_LOAD_ATTEMPTS) break;
      }
      if (url !== this.url) return;
      this.project = loaded.project;
      this.viewer = loaded.viewer;
      this.error = undefined;
      await this.plugin.rememberTitle(this.url, loaded.project.title);
      this.plugin.sync.schedule(this.url);
      this.plugin.refreshLinksPanes();
      this.plugin.projectUpdated(this.url, this.project);
      if (this.viewNumber !== undefined && !this.project.views.some((v) => v.number === this.viewNumber)) {
        this.viewNumber = undefined;
      }
      // Any view of this project that has a canvas gets it updated (only views opened as canvas have one).
      for (const v of this.project.views) await this.plugin.refreshCanvas(canvasKey(this.url, v), this.canvasBoard(this.project, v));
    } catch (e) {
      if (url === this.url) this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.loading = false;
      this.render(true);
    }
  }

  private currentView(): View | undefined {
    const views = this.project?.views ?? [];
    return views.find((v) => v.number === this.viewNumber) ?? views[0];
  }

  /** Rebuild the view. With keepPlace, the scroll position and filter box focus survive (used by refresh). */
  render(keepPlace = false): void {
    const root = this.contentEl;
    const oldBody = keepPlace ? root.querySelector(".ghp-body") : null;
    const oldInput = keepPlace ? root.querySelector<HTMLInputElement>(".ghp-quick-filter") : null;
    const place = oldBody && { top: oldBody.scrollTop, left: oldBody.scrollLeft };
    const caret = oldInput && oldInput === root.ownerDocument.activeElement ? oldInput.selectionStart : null;
    this.build(root);
    if (place) {
      const body = root.querySelector(".ghp-body");
      if (body) {
        body.scrollTop = place.top;
        body.scrollLeft = place.left;
      }
    }
    if (caret !== null) {
      const input = root.querySelector<HTMLInputElement>(".ghp-quick-filter");
      input?.focus();
      input?.setSelectionRange(caret, caret);
    }
  }

  /** A view as the shared board canvas (its saved filter only, not the quick filter). */
  private canvasBoard(project: Project, view: View): CanvasBoard {
    const links = this.plugin.links;
    return githubCanvas({
      project,
      view,
      viewer: this.viewer,
      today: localIsoDate(new Date()),
      noteFor: (item) => links.itemNote(item.id, itemKey(item.repository, item.number))?.path,
    });
  }

  /** Writes the current view to a .canvas file in the vault and opens it in Obsidian's Canvas. */
  openCanvas(): void {
    const view = this.currentView();
    if (!this.project || !view) {
      new Notice("Load the project first.");
      return;
    }
    void this.plugin.showCanvas(canvasKey(this.url, view), this.canvasBoard(this.project, view));
  }

  private build(root: HTMLElement): void {
    root.empty();
    root.addClass("ghp-root");

    const header = root.createDiv({ cls: "ghp-header" });
    const titleRow = header.createDiv({ cls: "ghp-title-row" });
    const title = titleRow.createEl("h3", { cls: "ghp-title" });
    if (this.project) {
      title.createEl("a", { text: this.project.title, href: this.project.url });
    } else {
      title.setText("GitHub project");
    }
    const refresh = titleRow.createEl("button", { cls: "clickable-icon ghp-refresh", attr: { "aria-label": "Refresh" } });
    setIcon(refresh, "refresh-cw");
    if (this.loading) refresh.addClass("ghp-spinning");
    refresh.onclick = () => void this.reload();
    const graph = titleRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Dependency graph" } });
    setIcon(graph, "git-fork");
    graph.onclick = () => void this.plugin.openGraph(this.url);
    const canvas = titleRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Open as canvas" } });
    setIcon(canvas, "layout-grid");
    canvas.onclick = () => this.openCanvas();

    if (this.error) {
      root.createDiv({ cls: "ghp-error", text: this.error });
    }
    if (!this.project) {
      if (this.loading) root.createDiv({ cls: "ghp-empty", text: "Loading project…" });
      return;
    }

    const project = this.project;
    const view = this.currentView();

    const tabs = header.createDiv({ cls: "ghp-tabs" });
    for (const v of project.views) {
      const tab = tabs.createEl("button", { cls: "ghp-tab" });
      setIcon(tab.createSpan({ cls: "ghp-tab-icon" }), layoutIcon(v.layout));
      tab.createSpan({ text: v.name });
      if (v === view) tab.addClass("is-active");
      tab.onclick = () => {
        this.viewNumber = v.number;
        this.app.workspace.requestSaveLayout();
        this.render();
      };
    }

    if (!view) {
      root.createDiv({ cls: "ghp-empty", text: "This project has no views." });
      return;
    }

    const filterRow = header.createDiv({ cls: "ghp-filter-row" });
    if (view.filter) filterRow.createSpan({ cls: "ghp-view-filter", text: view.filter, attr: { title: "Saved view filter" } });
    const input = filterRow.createEl("input", {
      type: "search",
      cls: "ghp-quick-filter",
      attr: { placeholder: "Filter, e.g. assignee:@me label:bug" },
    });
    input.value = this.quickFilter;
    input.oninput = () => {
      this.quickFilter = input.value;
      this.renderBody(body, project, view);
    };

    const body = root.createDiv({ cls: "ghp-body" });
    this.renderBody(body, project, view);
  }

  private renderBody(body: HTMLElement, project: Project, view: View): void {
    body.empty();
    const { items, filter } = applyView(project, view, { viewer: this.viewer, today: localIsoDate(new Date()) }, this.quickFilter);
    if (filter.unsupported.length) {
      body.createDiv({
        cls: "ghp-warning",
        text: `Ignored filter terms this plugin doesn't understand yet: ${filter.unsupported.join(" ")}`,
      });
    }
    if (view.layout === "board") {
      this.renderBoard(body, project, view, items);
    } else {
      if (view.layout === "roadmap") {
        body.createDiv({ cls: "ghp-warning", text: "Roadmap layout is coming soon. Showing this view as a table for now." });
      }
      this.renderTable(body, project, view, items);
    }
  }

  private renderBoard(body: HTMLElement, project: Project, view: View, items: Item[]): void {
    const columnField = boardColumnField(project, view);
    const laneField = view.groupBy.map((id) => fieldById(project, id)).find(Boolean);
    const cardFields = visibleFields(project, view).filter((f) => f.dataType !== "TITLE" && f !== columnField && f !== laneField);
    const lanes = laneField ? groupItems(items, laneField) : [{ key: "__all__", title: "", items }];

    for (const lane of lanes) {
      const laneEl = body.createDiv({ cls: "ghp-lane" });
      if (laneField) groupHeader(laneEl, lane, "ghp-lane-header");
      const board = laneEl.createDiv({ cls: "ghp-board" });
      for (const col of groupItems(lane.items, columnField, true)) {
        const colEl = board.createDiv({ cls: "ghp-column" });
        groupHeader(colEl, col, "ghp-column-header");
        const list = colEl.createDiv({ cls: "ghp-cards" });
        const targets: GroupTarget[] = [];
        if (columnField) targets.push({ field: columnField, key: col.key });
        for (const item of col.items) this.renderCard(list, item, cardFields, project, view, lane.key);
        this.makeDropZone(colEl, list, targets, laneField, lane.key, view);
        if (canAddTo(targets) && (!laneField || rawForGroupKey(laneField, lane.key) !== null)) {
          const add = colEl.createEl("button", { cls: "ghp-add-card", text: "+ Add item" });
          add.onclick = () => {
            const all = laneField && lane.key !== "__all__" ? [...targets, { field: laneField, key: lane.key }] : targets;
            new AddItemModal(this.app, col.title, (text) => void this.addItem(text, all)).open();
          };
        }
      }
    }
  }

  private makeDropZone(
    colEl: HTMLElement,
    list: HTMLElement,
    targets: GroupTarget[],
    laneField: Field | undefined,
    laneKey: string,
    view: View,
  ): void {
    colEl.ondragover = (e) => {
      if (!this.drag || !e.dataTransfer?.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      colEl.addClass("ghp-drop-target");
    };
    colEl.ondragleave = (e) => {
      if (!colEl.contains(e.relatedTarget as Node | null)) colEl.removeClass("ghp-drop-target");
    };
    colEl.ondrop = (e) => {
      e.preventDefault();
      colEl.removeClass("ghp-drop-target");
      const drag = this.drag;
      this.drag = undefined;
      if (!drag || !e.dataTransfer?.types.includes(DRAG_TYPE)) return;
      const all = [...targets];
      if (laneField && laneKey !== drag.laneKey) all.push({ field: laneField, key: laneKey });
      // Sorted views have no manual order, so only the column changes.
      const afterId = view.sortBy.length ? undefined : dropAnchor(list, e.clientY, drag.item.id);
      void this.editor.moveTo(drag.item, all, afterId);
    };
  }

  /** Add an item, and say so when the current view's filter hides it straight away. */
  private async addItem(text: string, targets: GroupTarget[] = []): Promise<void> {
    const item = await this.editor.add(text, targets);
    const view = this.currentView();
    if (!item || !this.project || !view) return;
    const ctx = { viewer: this.viewer, today: localIsoDate(new Date()) };
    const shown = applyView(this.project, view, ctx, this.quickFilter).items.some((i) => i.id === item.id);
    if (!shown) new Notice(`Added "${item.title}", but this view's filter hides it.`, 8000);
  }

  private linksBadge(parent: HTMLElement, item: Item): void {
    const links = this.plugin.links;
    if (!links.isReady) return;
    linksBadge(parent, this.app, links.linkedNotes(item), links.itemNote(item.id, itemKey(item.repository, item.number)));
  }

  /** Open the edit dialog for an item of this board. False if the board doesn't have it. */
  openItemById(id: string): boolean {
    const item = this.project?.items.find((i) => i.id === id);
    if (item) this.openItem(item);
    return !!item;
  }

  private openItem(item: Item): void {
    if (this.project) new ItemModal(this.app, this.project, item, this.editor, this.plugin.links).open();
  }

  private itemMenu(e: MouseEvent, item: Item, project: Project, view: View): void {
    e.preventDefault();
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("Edit…").setIcon("pencil").onClick(() => this.openItem(item)));
    const note = this.plugin.links.itemNote(item.id, itemKey(item.repository, item.number));
    if (note) menu.addItem((i) => i.setTitle("Open item note").setIcon("sticky-note").onClick((ev) => openNote(this.app, note, ev)));
    if (item.url) menu.addItem((i) => i.setTitle("Open on GitHub").setIcon("github").onClick(() => window.open(item.url)));
    const columnField = view.layout === "board" ? boardColumnField(project, view) : undefined;
    if (columnField && isEditable(columnField)) {
      menu.addSeparator();
      const current = item.values[columnField.id];
      const choices = columnField.options?.map((o) => ({ key: o.id, title: o.name })) ??
        columnField.iterations?.filter((it) => !it.completed).map((it) => ({ key: it.id, title: it.title })) ?? [];
      for (const c of [{ key: "__none__", title: `No ${columnField.name}` }, ...choices]) {
        const selected =
          c.key === "__none__"
            ? !current
            : (current?.kind === "singleSelect" && current.optionId === c.key) ||
              (current?.kind === "iteration" && current.iterationId === c.key);
        menu.addItem((i) =>
          i
            .setTitle(`Move to ${c.title}`)
            .setChecked(selected)
            .onClick(() => void this.editor.moveTo(item, [{ field: columnField, key: c.key }])),
        );
      }
    }
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Archive").setIcon("archive").onClick(() => void this.editor.archive(item)));
    menu.showAtMouseEvent(e);
  }

  private renderCard(parent: HTMLElement, item: Item, fields: Field[], project: Project, view: View, laneKey: string): void {
    const card = parent.createDiv({ cls: "ghp-card", attr: { "data-item-id": item.id, draggable: "true" } });
    card.ondragstart = (e) => {
      this.drag = { item, laneKey };
      e.dataTransfer?.setData("text/plain", item.url ?? item.title);
      e.dataTransfer?.setData(DRAG_TYPE, item.id);
      card.addClass("is-dragging");
    };
    card.ondragend = () => {
      card.removeClass("is-dragging");
      this.drag = undefined;
      this.queueRender(); // picks up anything that changed while the drag held rendering back
    };
    card.oncontextmenu = (e) => this.itemMenu(e, item, project, view);
    card.onclick = (e) => {
      if ((e.target as HTMLElement).closest("a, button")) return;
      this.openItem(item);
    };
    const top = card.createDiv({ cls: "ghp-card-meta" });
    setIcon(top.createSpan({ cls: `ghp-state ${stateClass(item)}` }), stateIcon(item));
    if (item.repository) top.createSpan({ text: `${item.repository.split("/")[1]} #${item.number}` });
    else top.createSpan({ text: item.type === "DRAFT_ISSUE" ? "Draft" : "Private" });
    top.createSpan({ cls: "ghp-spacer" });
    this.linksBadge(top, item);
    const more = top.createEl("button", { cls: "clickable-icon ghp-card-more", attr: { "aria-label": "Item actions" } });
    setIcon(more, "more-horizontal");
    more.onclick = (e) => this.itemMenu(e, item, project, view);

    const title = card.createDiv({ cls: "ghp-card-title" });
    if (item.url) title.createEl("a", { text: item.title, href: item.url });
    else title.setText(item.title);

    if (item.labels.length) {
      const labels = card.createDiv({ cls: "ghp-labels" });
      for (const l of item.labels) labels.createSpan({ cls: "ghp-label", text: l });
    }

    const details = card.createDiv({ cls: "ghp-card-fields" });
    for (const f of fields) {
      if (f.dataType === "LABELS" || isEmpty(item, f)) continue;
      const row = details.createDiv({ cls: "ghp-card-field" });
      row.createSpan({ cls: "ghp-field-name", text: f.name });
      row.createSpan({ cls: "ghp-field-value", text: displayValue(item, f) });
    }
  }

  private renderTable(body: HTMLElement, project: Project, view: View, items: Item[]): void {
    const cols = visibleFields(project, view);
    const groupField = view.groupBy.map((id) => fieldById(project, id)).find(Boolean);
    const groups = groupField ? groupItems(items, groupField) : [{ key: "__all__", title: "", items } as Group];

    const toolbar = body.createDiv({ cls: "ghp-table-toolbar" });
    const add = toolbar.createEl("button", { cls: "ghp-add-card", text: "+ Add item" });
    add.onclick = () => new AddItemModal(this.app, "", (text) => void this.addItem(text)).open();

    const wrap = body.createDiv({ cls: "ghp-table-wrap" });
    const table = wrap.createEl("table", { cls: "ghp-table" });
    const head = table.createEl("thead").createEl("tr");
    for (const c of cols) head.createEl("th", { text: c.name });

    const tbody = table.createEl("tbody");
    for (const g of groups) {
      if (groupField) {
        const tr = tbody.createEl("tr", { cls: "ghp-group-row" });
        const td = tr.createEl("td", { attr: { colspan: String(cols.length) } });
        groupHeader(td, g, "ghp-group-header");
      }
      for (const item of g.items) {
        const tr = tbody.createEl("tr");
        tr.oncontextmenu = (e) => this.itemMenu(e, item, project, view);
        for (const c of cols) {
          const td = tr.createEl("td");
          if (c.dataType === "TITLE") {
            setIcon(td.createSpan({ cls: `ghp-state ${stateClass(item)}` }), stateIcon(item));
            if (item.url) td.createEl("a", { text: item.title, href: item.url });
            else td.createSpan({ text: item.title });
            this.linksBadge(td, item);
            const edit = td.createEl("button", { cls: "clickable-icon ghp-row-edit", attr: { "aria-label": "Edit item" } });
            setIcon(edit, "pencil");
            edit.onclick = () => this.openItem(item);
          } else if (c.dataType === "LABELS") {
            for (const l of item.labels) td.createSpan({ cls: "ghp-label", text: l });
          } else if (isEditable(c)) {
            td.addClass("ghp-editable");
            td.setText(displayValue(item, c));
            td.onclick = () => {
              if (td.hasClass("is-editing")) return;
              td.addClass("is-editing");
              td.empty();
              const control = createFieldControl(
                td,
                c,
                item,
                (raw) => void this.editor.setValue(item, c, raw),
                () => this.render(true),
              );
              control.focus();
              // Leaving the cell without a change puts the plain value back.
              control.addEventListener("blur", () => window.setTimeout(() => this.queueRender(), 0));
            };
          } else {
            td.setText(displayValue(item, c));
          }
        }
      }
    }
    if (items.length === 0) body.createDiv({ cls: "ghp-empty", text: "No items match this view." });
  }
}

function groupHeader(parent: HTMLElement, g: Group, cls: string): void {
  const h = parent.createDiv({ cls });
  if (g.color) h.createSpan({ cls: `ghp-dot ghp-color-${g.color.toLowerCase()}` });
  h.createSpan({ cls: "ghp-group-title", text: g.title });
  h.createSpan({ cls: "ghp-count", text: String(g.items.length) });
}

function layoutIcon(layout: View["layout"]): string {
  return layout === "board" ? "kanban-square" : layout === "roadmap" ? "gantt-chart" : "table";
}

export function stateIcon(item: Item): string {
  if (item.type === "DRAFT_ISSUE") return "circle-dashed";
  if (item.type === "REDACTED") return "lock";
  if (item.type === "PULL_REQUEST") return item.state === "MERGED" ? "git-merge" : "git-pull-request";
  return item.state === "CLOSED" ? "check-circle" : "circle-dot";
}

export function stateClass(item: Item): string {
  if (item.type === "DRAFT_ISSUE" || item.type === "REDACTED") return "is-draft";
  return `is-${(item.state ?? "open").toLowerCase()}`;
}

/** Id of the card the dragged one should follow, given the drop height (null = top of the column). */
function dropAnchor(list: HTMLElement, clientY: number, draggedId: string): string | null {
  let anchor: string | null = null;
  for (const el of Array.from(list.querySelectorAll<HTMLElement>(".ghp-card"))) {
    const id = el.dataset.itemId;
    if (!id || id === draggedId) continue;
    const box = el.getBoundingClientRect();
    if (clientY < box.top + box.height / 2) break;
    anchor = id;
  }
  return anchor;
}

/** A column can take new items when every field that defines it is writable. */
function canAddTo(targets: GroupTarget[]): boolean {
  return targets.every((t) => rawForGroupKey(t.field, t.key) !== null);
}
