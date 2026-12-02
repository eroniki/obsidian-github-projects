import { App, Modal, Setting } from "obsidian";
import type { Item, Project } from "../model";
import type { ProjectEditor } from "../edit/ProjectEditor";
import { canEditTitle, editableFields, isContentUrl } from "../edit/fieldInput";
import { createFieldControl } from "./controls";
import type { LinkIndex } from "../links/LinkIndex";
import { itemKey } from "../links/refs";
import { openNote, renderNoteList } from "../links/linksUi";

/** Shows every editable field of one item; each change is saved immediately. */
export class ItemModal extends Modal {
  constructor(
    app: App,
    private readonly project: Project,
    private readonly item: Item,
    private readonly editor: ProjectEditor,
    private readonly links?: LinkIndex,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, item } = this;
    this.modalEl.addClass("ghp-item-modal");
    contentEl.empty();

    const meta = contentEl.createDiv({ cls: "ghp-modal-meta" });
    meta.setText(
      item.repository ? `${item.repository} #${item.number}` : item.type === "DRAFT_ISSUE" ? "Draft issue" : "Item",
    );
    if (item.url) {
      meta.appendText(" · ");
      meta.createEl("a", { text: "Open on GitHub", href: item.url });
    }

    if (canEditTitle(item)) {
      const title = contentEl.createEl("input", { type: "text", cls: "ghp-modal-title" });
      title.value = item.title;
      const save = () => void this.editor.setTitle(item, title.value);
      title.onblur = save;
      title.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          title.blur();
        }
      };
    } else {
      contentEl.createEl("h3", { text: item.title });
    }

    for (const field of editableFields(this.project)) {
      const setting = new Setting(contentEl).setName(field.name);
      createFieldControl(setting.controlEl, field, item, (raw) => void this.editor.setValue(item, field, raw));
    }

    if (item.assignees.length || item.labels.length) {
      const info = contentEl.createDiv({ cls: "ghp-modal-info" });
      if (item.assignees.length) info.createDiv({ text: `Assignees: ${item.assignees.join(", ")}` });
      if (item.labels.length) info.createDiv({ text: `Labels: ${item.labels.join(", ")}` });
    }

    this.renderLinks(contentEl);

    new Setting(contentEl).addButton((b) =>
      b
        .setButtonText("Archive")
        .setWarning()
        .onClick(() => {
          void this.editor.archive(item);
          this.close();
        }),
    );
  }

  /** The item's own note and the notes that mention or link to it. */
  private renderLinks(el: HTMLElement): void {
    const links = this.links;
    if (!links?.isReady) return;
    const { item } = this;
    const own = links.itemNote(item.id, itemKey(item.repository, item.number));
    const notes = links.linkedNotes(item);
    const section = el.createDiv({ cls: "ghp-modal-links" });
    const head = section.createDiv({ cls: "ghp-modal-links-head" });
    head.createEl("h4", { text: notes.length ? `Linked notes (${notes.length})` : "Linked notes" });
    if (own) {
      const open = head.createEl("button", { text: "Open item note" });
      open.onclick = (e) => {
        this.close();
        openNote(this.app, own, e);
      };
    }
    if (notes.length) renderNoteList(section, this.app, notes, { hoverPopover: null }, () => this.close());
    else {
      const key = itemKey(item.repository, item.number);
      section.createDiv({
        cls: "ghp-muted",
        text: key
          ? `No notes mention ${key} yet. Paste its GitHub link or write ${key} in any note.`
          : own
            ? "No notes link to this item's note yet."
            : "Draft issues can be linked once they have a note (turn on note sync for this project).",
      });
    }
  }

  onClose(): void {
    // Flush a title or text box that still has focus, so closing with Esc doesn't lose the edit.
    const active = this.contentEl.ownerDocument.activeElement;
    if (active?.instanceOf(HTMLInputElement) && this.contentEl.contains(active)) active.blur();
    this.contentEl.empty();
  }
}

/** Asks for a draft title or an issue/PR URL. */
export class AddItemModal extends Modal {
  constructor(
    app: App,
    private readonly where: string,
    private readonly submit: (text: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: this.where ? `Add item to ${this.where}` : "Add item" });
    const input = contentEl.createEl("input", {
      type: "text",
      cls: "ghp-add-input",
      attr: { placeholder: "Title for a new draft, or an issue / pull request URL" },
    });
    const hint = contentEl.createDiv({ cls: "ghp-muted ghp-add-hint", text: "Creates a draft issue." });
    input.oninput = () =>
      hint.setText(isContentUrl(input.value) ? "Adds this issue or pull request to the project." : "Creates a draft issue.");
    const go = () => {
      if (!input.value.trim()) return;
      this.submit(input.value);
      this.close();
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        go();
      }
    };
    new Setting(contentEl).addButton((b) => b.setButtonText("Add").setCta().onClick(go));
    window.setTimeout(() => input.focus(), 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
