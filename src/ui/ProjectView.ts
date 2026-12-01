import { ItemView, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type GitHubProjectsPlugin from "../main";
import type { Field, Item, Project, View } from "../model";
import { parseProjectUrl } from "../github/projectUrl";
import { applyView, boardColumnField, fieldById, groupItems, visibleFields, type Group } from "../views/layout";
import { clampRefreshMinutes } from "../settings";
import { displayValue, isEmpty, localIsoDate } from "../views/values";

export const VIEW_TYPE_PROJECT = "github-project-view";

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

  constructor(leaf: WorkspaceLeaf, private readonly plugin: GitHubProjectsPlugin) {
    super(leaf);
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
  }

  async onClose(): Promise<void> {
    if (this.refreshTimer) window.clearInterval(this.refreshTimer);
  }

  scheduleRefresh(): void {
    if (this.refreshTimer) window.clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    const minutes = clampRefreshMinutes(this.plugin.settings.refreshMinutes);
    if (minutes > 0) {
      // Cleared in onClose and whenever the setting changes.
      this.refreshTimer = window.setInterval(() => void this.reload(), minutes * 60_000);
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
      const loaded = await this.plugin.client().loadProject(ref);
      if (url !== this.url) return;
      this.project = loaded.project;
      this.viewer = loaded.viewer;
      this.error = undefined;
      await this.plugin.rememberTitle(this.url, loaded.project.title);
      if (this.viewNumber !== undefined && !this.project.views.some((v) => v.number === this.viewNumber)) {
        this.viewNumber = undefined;
      }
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
        for (const item of col.items) this.renderCard(list, item, cardFields);
      }
    }
  }

  private renderCard(parent: HTMLElement, item: Item, fields: Field[]): void {
    const card = parent.createDiv({ cls: "ghp-card" });
    const top = card.createDiv({ cls: "ghp-card-meta" });
    setIcon(top.createSpan({ cls: `ghp-state ${stateClass(item)}` }), stateIcon(item));
    if (item.repository) top.createSpan({ text: `${item.repository.split("/")[1]} #${item.number}` });
    else top.createSpan({ text: item.type === "DRAFT_ISSUE" ? "Draft" : "Private" });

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
        for (const c of cols) {
          const td = tr.createEl("td");
          if (c.dataType === "TITLE") {
            setIcon(td.createSpan({ cls: `ghp-state ${stateClass(item)}` }), stateIcon(item));
            if (item.url) td.createEl("a", { text: item.title, href: item.url });
            else td.createSpan({ text: item.title });
          } else if (c.dataType === "LABELS") {
            for (const l of item.labels) td.createSpan({ cls: "ghp-label", text: l });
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

function stateIcon(item: Item): string {
  if (item.type === "DRAFT_ISSUE") return "circle-dashed";
  if (item.type === "REDACTED") return "lock";
  if (item.type === "PULL_REQUEST") return item.state === "MERGED" ? "git-merge" : "git-pull-request";
  return item.state === "CLOSED" ? "check-circle" : "circle-dot";
}

function stateClass(item: Item): string {
  if (item.type === "DRAFT_ISSUE" || item.type === "REDACTED") return "is-draft";
  return `is-${(item.state ?? "open").toLowerCase()}`;
}
