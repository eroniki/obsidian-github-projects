import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type GitHubProjectsPlugin from "./main";
import { parseProjectUrl } from "./github/projectUrl";
import type { SyncState } from "./sync/SyncManager";
import { normalizePrefix } from "./sync/graphFields";
import { DEFAULT_CANVAS_FOLDER, type CanvasSettings } from "./canvas/canvasFile";

export interface SavedProject {
  url: string;
  /** Display name, filled in after the first successful load. */
  title?: string;
  /** Vault folder that holds one note per item; empty turns note sync off. */
  notesFolder?: string;
}

export interface GitHubProjectsSettings extends CanvasSettings {
  token: string;
  projects: SavedProject[];
  /** Minutes between automatic refreshes of open boards; 0 disables. */
  refreshMinutes: number;
  /** Last frontmatter synced for each item, per project URL (used to spot edits made in notes). */
  syncState: SyncState;
  /** Item notes get tags like gh/status/done under this prefix; empty turns them off. */
  tagPrefix: string;
}

export const DEFAULT_SETTINGS: GitHubProjectsSettings = {
  token: "",
  projects: [],
  refreshMinutes: 0,
  syncState: {},
  tagPrefix: "gh",
  canvasFolder: DEFAULT_CANVAS_FOLDER,
  canvases: {},
};

/** 0 (off) or at least one minute, so a typo like 0.001 can't hammer the GitHub API. */
export function clampRefreshMinutes(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.max(1, n) : 0;
}

export class GitHubProjectsSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: GitHubProjectsPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("GitHub token")
      .setDesc(
        'A personal access token. Classic tokens need the "project" scope (and "repo" for private repositories); ' +
          "fine-grained tokens need read and write access to Projects. Stored in this vault's plugin data.",
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("ghp_...")
          .setValue(this.plugin.settings.token)
          .onChange(async (value) => {
            this.plugin.settings.token = value.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Auto refresh")
      .setDesc("Minutes between automatic refreshes of open boards. 0 turns it off.")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.refreshMinutes)).onChange(async (value) => {
          this.plugin.settings.refreshMinutes = clampRefreshMinutes(Number(value));
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Canvas folder")
      .setDesc("Where \u201cOpen as canvas\u201d puts board canvases. Each canvas updates when its project refreshes; your own notes and arrows on it are kept.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_CANVAS_FOLDER)
          .setValue(this.plugin.settings.canvasFolder)
          .onChange(async (value) => {
            this.plugin.settings.canvasFolder = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Projects")
      .setDesc(
        "Give a project a notes folder to keep one note per item there. Each note's frontmatter holds the item's fields " +
          "(handy for Dataview and Bases); editing title or a project field in a note sends the change to GitHub.",
      )
      .setHeading();

    new Setting(containerEl)
      .setName("Field tags")
      .setDesc(
        "Item notes get a tag for each field value, such as #gh/status/in-progress, #gh/sprint/sprint-12 and " +
          "#gh/assignee/you, so the graph view can group and color them. Tags under this prefix are managed by the " +
          "plugin; your other tags are kept. Leave empty to turn this off.",
      )
      .addText((text) =>
        text
          .setPlaceholder("gh")
          .setValue(this.plugin.settings.tagPrefix)
          .onChange(async (value) => {
            this.plugin.settings.tagPrefix = normalizePrefix(value);
            await this.plugin.saveSettings();
          }),
      );

    for (const [index, project] of this.plugin.settings.projects.entries()) {
      new Setting(containerEl)
        .setName(project.title ?? project.url)
        .setDesc(project.title ? project.url : "")
        .addButton((b) => b.setButtonText("Open").onClick(() => this.plugin.openProject(project.url)))
        .addText((text) =>
          text
            .setPlaceholder("Notes folder (off)")
            .setValue(project.notesFolder ?? "")
            .onChange(async (value) => {
              project.notesFolder = value.trim() || undefined;
              await this.plugin.saveSettings();
            }),
        )
        .addExtraButton((b) =>
          b
            .setIcon("refresh-cw")
            .setTooltip("Sync notes now")
            .onClick(() => {
              if (!project.notesFolder) new Notice("Type a notes folder first.");
              else void this.plugin.sync.syncProject(project.url);
            }),
        )
        .addExtraButton((b) =>
          b
            .setIcon("trash")
            .setTooltip("Remove")
            .onClick(async () => {
              this.plugin.settings.projects.splice(index, 1);
              await this.plugin.saveSettings();
              this.display();
            }),
        );
    }

    let draft = "";
    new Setting(containerEl)
      .setName("Add a project")
      .setDesc("Paste a project URL, e.g. https://github.com/users/you/projects/1 or https://github.com/orgs/acme/projects/5")
      .addText((text) => text.setPlaceholder("https://github.com/users/.../projects/1").onChange((v) => (draft = v)))
      .addButton((b) =>
        b
          .setButtonText("Add")
          .setCta()
          .onClick(async () => {
            const ref = parseProjectUrl(draft);
            if (!ref) {
              new Notice("That doesn't look like a GitHub project URL.");
              return;
            }
            const url = draft.trim();
            if (this.plugin.settings.projects.some((p) => p.url === url)) {
              new Notice("That project is already in the list.");
              return;
            }
            this.plugin.settings.projects.push({ url });
            await this.plugin.saveSettings();
            this.display();
          }),
      );
  }
}
