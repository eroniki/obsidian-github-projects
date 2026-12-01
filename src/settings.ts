import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type GitHubProjectsPlugin from "./main";
import { parseProjectUrl } from "./github/projectUrl";

export interface SavedProject {
  url: string;
  /** Display name, filled in after the first successful load. */
  title?: string;
}

export interface GitHubProjectsSettings {
  token: string;
  projects: SavedProject[];
  /** Minutes between automatic refreshes of open boards; 0 disables. */
  refreshMinutes: number;
}

export const DEFAULT_SETTINGS: GitHubProjectsSettings = {
  token: "",
  projects: [],
  refreshMinutes: 0,
};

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
          const n = Number(value);
          this.plugin.settings.refreshMinutes = Number.isFinite(n) && n >= 0 ? n : 0;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl).setName("Projects").setHeading();

    for (const [index, project] of this.plugin.settings.projects.entries()) {
      new Setting(containerEl)
        .setName(project.title ?? project.url)
        .setDesc(project.title ? project.url : "")
        .addButton((b) => b.setButtonText("Open").onClick(() => this.plugin.openProject(project.url)))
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
            this.plugin.settings.projects.push({ url: draft.trim() });
            await this.plugin.saveSettings();
            this.display();
          }),
      );
  }
}
