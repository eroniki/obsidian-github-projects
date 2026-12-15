import { Notice, Plugin, requestUrl, SuggestModal, TFile, type App, type Editor } from "obsidian";
import { GitHubClient, type ProjectApi, type Transport } from "./github/client";
import { parseProjectUrl } from "./github/projectUrl";
import { DEFAULT_SETTINGS, GitHubProjectsSettingTab, type GitHubProjectsSettings, type SavedProject } from "./settings";
import { ProjectView, VIEW_TYPE_PROJECT } from "./ui/ProjectView";
import { SyncManager } from "./sync/SyncManager";
import type { Item, Project } from "./model";
import { LinkIndex } from "./links/LinkIndex";
import { LinksView, VIEW_TYPE_LINKS } from "./links/LinksView";
import { HOVER_SOURCE } from "./links/linksUi";
import { bareRefs, itemKey, shortLabel } from "./links/refs";
import { GraphView, VIEW_TYPE_GRAPH } from "./graph/GraphView";
import { colorGroups, colorTargets, type ColorTarget } from "./graph/graphColors";
import { applyGraphColors } from "./graph/applyColors";
import { normalizePrefix } from "./sync/graphFields";
import { refreshBoardCanvas, showBoardCanvas, trackCanvasRenames } from "./canvas/canvasFile";
import type { CanvasBoard } from "./canvas/boardCanvas";

/** requestUrl goes through Obsidian's network layer, which avoids CORS and works on mobile. */
const obsidianTransport: Transport = async (url, body, headers) => {
  const res = await requestUrl({ url, method: "POST", body, headers, throw: false });
  let json: unknown = null;
  try {
    json = res.json;
  } catch {
    json = { message: res.text };
  }
  return { status: res.status, json, headers: res.headers };
};

export default class GitHubProjectsPlugin extends Plugin {
  settings: GitHubProjectsSettings = DEFAULT_SETTINGS;
  sync!: SyncManager;
  links!: LinkIndex;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.sync = new SyncManager(this);
    this.register(() => this.sync.unload());
    this.links = new LinkIndex(this.app);
    this.register(() => this.links.unload());
    this.registerEvent(
      this.app.metadataCache.on("changed", (file, data) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        this.sync.noteChanged(file);
        this.links.update(file, data);
      }),
    );
    this.registerEvent(this.app.metadataCache.on("resolved", () => this.links.linksResolved()));
    this.registerEvent(this.app.vault.on("delete", (file) => this.links.delete(file.path)));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.links.rename(oldPath, file.path)));
    this.app.workspace.onLayoutReady(() => void this.links.build());

    this.registerView(VIEW_TYPE_LINKS, (leaf) => new LinksView(leaf, this));
    this.registerHoverLinkSource(HOVER_SOURCE, { display: "GitHub Projects", defaultMod: true });
    this.addCommand({ id: "open-links-pane", name: "Show GitHub links for the current note", callback: () => void this.openLinksPane() });
    this.addCommand({
      id: "link-mentions",
      name: "Link GitHub mentions in this note to item notes",
      editorCallback: (editor, ctx) => this.linkMentions(editor, ctx.file),
    });
    this.addCommand({ id: "sync-notes", name: "Sync project notes", callback: () => this.sync.syncAllProjects() });
    this.registerView(VIEW_TYPE_PROJECT, (leaf) => new ProjectView(leaf, this));
    this.registerView(VIEW_TYPE_GRAPH, (leaf) => new GraphView(leaf, this));
    this.addCommand({
      id: "open-graph",
      name: "Open project dependency graph",
      callback: () => this.withProject((url) => void this.openGraph(url)),
    });
    this.addCommand({
      id: "graph-colors",
      name: "Color the graph view by a project field",
      callback: () => this.withProject((url) => void this.colorGraph(url)),
    });
    this.addCommand({
      id: "open-as-canvas",
      name: "Open current view as canvas",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView);
        if (!view) return false;
        if (!checking) view.openCanvas();
        return true;
      },
    });
    trackCanvasRenames(this, () => this.settings, () => this.saveData(this.settings));
    this.addSettingTab(new GitHubProjectsSettingTab(this.app, this));

    this.addRibbonIcon("kanban-square", "Open GitHub project", () => this.pickProject());
    this.addCommand({ id: "open-project", name: "Open project", callback: () => this.pickProject() });
    this.addCommand({
      id: "refresh-projects",
      name: "Refresh open projects",
      callback: () => this.projectViews().forEach((v) => void v.reload()),
    });
  }

  client(): GitHubClient {
    return new GitHubClient(this.settings.token, obsidianTransport);
  }

  /** A ProjectApi that always writes with the current token, even if it changes later. */
  api(): ProjectApi {
    return new Proxy({} as ProjectApi, {
      get: (_t, prop: keyof ProjectApi) => {
        const client = this.client();
        return (client[prop] as (...a: unknown[]) => unknown).bind(client);
      },
    });
  }

  projectViews(): ProjectView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_PROJECT)
      .map((l) => l.view)
      .filter((v): v is ProjectView => v instanceof ProjectView);
  }

  /** Every project loaded right now: open boards first, then ones loaded for note sync. */
  loadedProjects(): { url: string; project: Project }[] {
    const out = new Map<string, Project>();
    for (const v of this.projectViews()) if (v.currentProject) out.set(v.projectUrl, v.currentProject);
    for (const p of this.sync.loadedProjects()) if (!out.has(p.url)) out.set(p.url, p.project);
    return [...out].map(([url, project]) => ({ url, project }));
  }

  /** Find a project item by "owner/repo#12" or item id among the loaded projects. */
  findItem(key: string | undefined, id: string | undefined): { item: Item; project: Project; url: string } | undefined {
    for (const { url, project } of this.loadedProjects()) {
      const item = project.items.find((i) => (id && i.id === id) || (key && itemKey(i.repository, i.number) === key));
      if (item) return { item, project, url };
    }
    return undefined;
  }

  /** Open an item's edit dialog on its open board. False when no open board has it. */
  editItem(projectUrl: string, itemId: string): boolean {
    const view = this.projectViews().find((v) => v.projectUrl === projectUrl);
    return !!view?.openItemById(itemId);
  }

  refreshLinksPanes(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_LINKS)) {
      if (leaf.view instanceof LinksView) leaf.view.refresh();
    }
  }

  async openLinksPane(): Promise<void> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_LINKS)[0];
    if (!leaf) {
      const right = this.app.workspace.getRightLeaf(false);
      if (!right) return;
      await right.setViewState({ type: VIEW_TYPE_LINKS, active: true });
      leaf = right;
    }
    await this.app.workspace.revealLeaf(leaf);
  }

  /**
   * Rewrite bare mentions (GitHub URLs, owner/repo#12) as wikilinks to the items' notes, so
   * Obsidian's own backlinks and graph see them. Only items with a synced note are linked.
   */
  private linkMentions(editor: Editor, file: TFile | null): void {
    if (!file) return;
    const text = editor.getValue();
    const changes = [];
    const missing = new Set<string>();
    for (const ref of bareRefs(text)) {
      const note = this.links.itemNote(undefined, ref.key);
      if (!note) {
        missing.add(ref.key);
        continue;
      }
      if (note.path === file.path) continue;
      const linktext = this.app.metadataCache.fileToLinktext(note, file.path, true);
      const alias = ref.kind === "url" ? shortLabel(ref.key) : ref.text;
      changes.push({ from: editor.offsetToPos(ref.start), to: editor.offsetToPos(ref.end), text: `[[${linktext}|${alias}]]` });
    }
    if (changes.length) editor.transaction({ changes });
    const skipped = missing.size ? ` ${missing.size} item${missing.size === 1 ? " has" : "s have"} no note yet (turn on note sync for its project).` : "";
    new Notice(
      changes.length
        ? `Linked ${changes.length} mention${changes.length === 1 ? "" : "s"} to item notes.${skipped}`
        : `Nothing to link in this note.${skipped}`,
    );
  }

  /** Open (or focus) the dependency graph for a project. */
  async openGraph(url: string): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_GRAPH).find((l) => l.view.getState().url === url);
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: VIEW_TYPE_GRAPH, active: true, state: { url } });
    await this.app.workspace.revealLeaf(leaf);
  }

  /** A board or note sync loaded a fresh copy of a project: redraw its graphs. */
  projectUpdated(url: string, project: Project): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_GRAPH)) {
      if (leaf.view instanceof GraphView && leaf.view.projectUrl === url) leaf.view.projectUpdated(project);
    }
  }

  /** Set Obsidian's graph color groups from a field's values, using GitHub's own option colors. */
  private async colorGraph(url: string): Promise<void> {
    const prefix = normalizePrefix(this.settings.tagPrefix);
    if (!prefix) {
      new Notice("Turn on field tags (Settings → GitHub Projects → Field tags) first: the graph colors notes by those tags.");
      return;
    }
    let project = this.loadedProjects().find((p) => p.url === url)?.project;
    if (!project) {
      const ref = parseProjectUrl(url);
      if (!ref) return;
      try {
        project = (await this.client().loadProject(ref)).project;
      } catch (e) {
        new Notice(`Couldn't load the project: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    }
    const targets = colorTargets(project);
    if (!targets.length) {
      new Notice("This project has no fields to color by.");
      return;
    }
    new ColorTargetPicker(this.app, targets, (t) => void this.applyColors(url, prefix, t)).open();
  }

  private async applyColors(url: string, prefix: string, t: ColorTarget): Promise<void> {
    const groups = colorGroups(prefix, t);
    let live: boolean;
    try {
      live = await applyGraphColors(this.app, groups, prefix);
    } catch (e) {
      new Notice(`Couldn't update the graph colors: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    const synced = this.sync.folderFor(url) ? "" : " Turn on note sync for this project so its items have notes to color.";
    new Notice(
      `Graph colored by ${t.name} (${groups.length} groups).` + (live ? "" : " Close and reopen the graph to see them.") + synced,
      8000,
    );
  }

  /** Run with one project: the only one, or the one the user picks. */
  private withProject(run: (url: string) => void): void {
    const projects = this.settings.projects;
    if (!projects.length) {
      new Notice("Add a project URL in Settings → GitHub Projects first.");
      return;
    }
    if (projects.length === 1) run(projects[0].url);
    else new ProjectPicker(this.app, projects, (p) => run(p.url)).open();
  }

  pickProject(): void {
    const projects = this.settings.projects;
    if (!this.settings.token) {
      new Notice("Add a GitHub token in Settings → GitHub Projects first.");
      return;
    }
    if (projects.length === 0) {
      new Notice("Add a project URL in Settings → GitHub Projects first.");
      return;
    }
    if (projects.length === 1) {
      void this.openProject(projects[0].url);
      return;
    }
    new ProjectPicker(this.app, projects, (p) => void this.openProject(p.url)).open();
  }

  async openProject(url: string): Promise<void> {
    if (!parseProjectUrl(url)) {
      new Notice(`Not a GitHub project URL: ${url}`);
      return;
    }
    const existing = this.app.workspace
      .getLeavesOfType(VIEW_TYPE_PROJECT)
      .find((l) => l.view.getState().url === url);
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: VIEW_TYPE_PROJECT, active: true, state: { url } });
    await this.app.workspace.revealLeaf(leaf);
  }

  async rememberTitle(url: string, title: string): Promise<void> {
    const saved = this.settings.projects.find((p) => p.url === url);
    if (saved && saved.title !== title) {
      saved.title = title;
      await this.saveSettings();
    }
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<GitHubProjectsSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...saved };
    this.settings.projects = [...(this.settings.projects ?? [])];
    this.settings.syncState = { ...(this.settings.syncState ?? {}) };
    this.settings.canvases = { ...(this.settings.canvases ?? {}) };
  }

  /** Writes a project view's canvas and opens it. */
  showCanvas(key: string, board: CanvasBoard): Promise<void> {
    return showBoardCanvas(this.app, this.settings, () => this.saveData(this.settings), key, board);
  }

  /** Updates a project view's canvas, when it has one. */
  refreshCanvas(key: string, board: CanvasBoard): Promise<void> {
    return refreshBoardCanvas(this.app, this.settings, () => this.saveData(this.settings), key, board);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.projectViews().forEach((v) => v.scheduleRefresh());
  }
}

class ColorTargetPicker extends SuggestModal<ColorTarget> {
  constructor(app: App, private readonly targets: ColorTarget[], private readonly onPick: (t: ColorTarget) => void) {
    super(app);
    this.setPlaceholder("Color the graph by…");
  }

  getSuggestions(query: string): ColorTarget[] {
    const q = query.toLowerCase();
    return this.targets.filter((t) => t.name.toLowerCase().includes(q));
  }

  renderSuggestion(t: ColorTarget, el: HTMLElement): void {
    el.createDiv({ text: t.name.charAt(0).toUpperCase() + t.name.slice(1) });
    const swatches = el.createDiv({ cls: "ghp-graph-legend" });
    for (const v of t.values.slice(0, 8)) {
      const chip = swatches.createSpan({ cls: "ghp-graph-legend-item" });
      chip.createSpan({ cls: "ghp-graph-swatch" }).style.background = v.color;
      chip.createSpan({ text: v.value });
    }
    if (t.values.length > 8) swatches.createSpan({ cls: "ghp-muted", text: `+${t.values.length - 8} more` });
  }

  onChooseSuggestion(t: ColorTarget): void {
    this.onPick(t);
  }
}

class ProjectPicker extends SuggestModal<SavedProject> {
  constructor(app: App, private readonly projects: SavedProject[], private readonly onPick: (p: SavedProject) => void) {
    super(app);
    this.setPlaceholder("Pick a GitHub project");
  }

  getSuggestions(query: string): SavedProject[] {
    const q = query.toLowerCase();
    return this.projects.filter((p) => (p.title ?? p.url).toLowerCase().includes(q) || p.url.toLowerCase().includes(q));
  }

  renderSuggestion(p: SavedProject, el: HTMLElement): void {
    el.createDiv({ text: p.title ?? p.url });
    if (p.title) el.createEl("small", { text: p.url, cls: "ghp-muted" });
  }

  onChooseSuggestion(p: SavedProject): void {
    this.onPick(p);
  }
}
