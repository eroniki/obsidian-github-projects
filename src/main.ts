import { Notice, Plugin, requestUrl, SuggestModal, TFile, type App } from "obsidian";
import { GitHubClient, type ProjectApi, type Transport } from "./github/client";
import { parseProjectUrl } from "./github/projectUrl";
import { DEFAULT_SETTINGS, GitHubProjectsSettingTab, type GitHubProjectsSettings, type SavedProject } from "./settings";
import { ProjectView, VIEW_TYPE_PROJECT } from "./ui/ProjectView";
import { SyncManager } from "./sync/SyncManager";

/** requestUrl goes through Obsidian's network layer, which avoids CORS and works on mobile. */
const obsidianTransport: Transport = async (url, body, headers) => {
  const res = await requestUrl({ url, method: "POST", body, headers, throw: false });
  let json: unknown = null;
  try {
    json = res.json;
  } catch {
    json = { message: res.text };
  }
  return { status: res.status, json };
};

export default class GitHubProjectsPlugin extends Plugin {
  settings: GitHubProjectsSettings = DEFAULT_SETTINGS;
  sync!: SyncManager;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.sync = new SyncManager(this);
    this.register(() => this.sync.unload());
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (file instanceof TFile && file.extension === "md") this.sync.noteChanged(file);
      }),
    );
    this.addCommand({ id: "sync-notes", name: "Sync project notes", callback: () => this.sync.syncAllProjects() });
    this.registerView(VIEW_TYPE_PROJECT, (leaf) => new ProjectView(leaf, this));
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
    this.app.workspace.revealLeaf(leaf);
  }

  async rememberTitle(url: string, title: string): Promise<void> {
    const saved = this.settings.projects.find((p) => p.url === url);
    if (saved && saved.title !== title) {
      saved.title = title;
      await this.saveSettings();
    }
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.settings.projects = [...(this.settings.projects ?? [])];
    this.settings.syncState = { ...(this.settings.syncState ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.projectViews().forEach((v) => v.scheduleRefresh());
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
