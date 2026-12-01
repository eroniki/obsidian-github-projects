import type { ProjectApi } from "../github/client";
import type { Field, FieldValue, Item, Project } from "../model";
import { canEditTitle, isContentUrl, parseFieldInput, rawForGroupKey } from "./fieldInput";

export interface GroupTarget {
  field: Field;
  key: string;
}

export interface EditorHooks {
  /** Local state changed (optimistically or by a rollback): re-render. */
  changed(): void;
  /** A write failed and was rolled back. The view should tell the user and resync. */
  failed(message: string, fromGitHub: boolean): void;
}

type Undo = () => void;

/**
 * Applies edits to the in-memory project immediately, then sends them to GitHub.
 * If GitHub rejects a write, the local change is rolled back and hooks.failed is called.
 */
export class ProjectEditor {
  private pendingCount = 0;
  private startedCount = 0;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly api: ProjectApi,
    private readonly project: () => Project | undefined,
    private readonly hooks: EditorHooks,
  ) {}

  get pending(): number {
    return this.pendingCount;
  }

  /** Goes up each time a write starts. A load that sees it change may predate that write. */
  get revision(): number {
    return this.startedCount;
  }

  /** Resolves once no write is queued or on its way to GitHub. */
  settled(): Promise<void> {
    return this.pendingCount === 0 ? Promise.resolve() : this.tail.then(() => this.settled());
  }

  /** Writes go to GitHub one at a time and in order, so two quick edits can't land the wrong way round. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    this.pendingCount++;
    this.startedCount++;
    const result = this.tail.then(work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result.finally(() => this.pendingCount--);
  }

  /**
   * The copy of an item in the project as it is now. A dialog or menu can hold an item from before
   * a refresh; editing that stale object would change nothing on screen.
   */
  private live(item: Item): Item {
    return this.project()?.items.find((i) => i.id === item.id) ?? item;
  }

  /** Set (or clear, with "") one field. Returns false if the input was invalid or GitHub refused it. */
  setValue(stale: Item, field: Field, raw: string): Promise<boolean> {
    const item = this.live(stale);
    const project = this.project();
    if (!project) return Promise.resolve(false);
    const parsed = parseFieldInput(field, raw);
    if (!parsed.ok) {
      this.hooks.failed(parsed.error, false);
      return Promise.resolve(false);
    }
    return this.run(
      () => setLocal(item, field.id, parsed.local),
      () =>
        parsed.remote === null
          ? this.api.clearFieldValue(project.id, item.id, field.id)
          : this.api.setFieldValue(project.id, item.id, field.id, parsed.remote),
    );
  }

  setTitle(stale: Item, title: string): Promise<boolean> {
    const item = this.live(stale);
    const clean = title.trim();
    if (!clean || clean === item.title || !canEditTitle(item)) return Promise.resolve(false);
    const before = item.title;
    return this.run(
      () => {
        item.title = clean;
        return () => (item.title = before);
      },
      () => this.api.setTitle(item.type, item.contentId!, clean),
    );
  }

  /**
   * Drop an item into a column/lane: sets each target field, and when afterId is not undefined
   * also moves it to sit after that item (null = top).
   */
  moveTo(stale: Item, targets: GroupTarget[], afterId?: string | null): Promise<boolean> {
    const item = this.live(stale);
    const project = this.project();
    if (!project) return Promise.resolve(false);
    const changes: { field: Field; local: FieldValue | undefined; remote: () => Promise<void> }[] = [];
    for (const t of targets) {
      const raw = rawForGroupKey(t.field, t.key);
      if (raw === null) {
        this.hooks.failed(`Items can't be moved by ${t.field.name} from Obsidian yet`, false);
        return Promise.resolve(false);
      }
      const parsed = parseFieldInput(t.field, raw);
      if (!parsed.ok) {
        this.hooks.failed(parsed.error, false);
        return Promise.resolve(false);
      }
      if (sameValue(item.values[t.field.id], parsed.local)) continue;
      changes.push({
        field: t.field,
        local: parsed.local,
        remote: () =>
          parsed.remote === null
            ? this.api.clearFieldValue(project.id, item.id, t.field.id)
            : this.api.setFieldValue(project.id, item.id, t.field.id, parsed.remote),
      });
    }
    const reorder = afterId !== undefined && afterId !== item.id;
    if (!changes.length && !reorder) return Promise.resolve(true);
    return this.run(
      () => {
        const undos = changes.map((c) => setLocal(item, c.field.id, c.local));
        if (reorder) undos.push(moveLocal(project, item, afterId ?? null));
        return () => undos.reverse().forEach((u) => u());
      },
      async () => {
        for (const c of changes) await c.remote();
        if (reorder) await this.api.move(project.id, item.id, afterId ?? null);
      },
    );
  }

  archive(stale: Item): Promise<boolean> {
    const item = this.live(stale);
    const project = this.project();
    if (!project) return Promise.resolve(false);
    return this.run(
      () => {
        const before = item.archived;
        item.archived = true;
        return () => (item.archived = before);
      },
      () => this.api.archive(project.id, item.id),
    );
  }

  /**
   * Add a new draft (from a title) or an existing issue/PR (from its URL), then put it in the given groups.
   * Not optimistic: the item appears once GitHub has created it.
   */
  async add(titleOrUrl: string, targets: GroupTarget[] = []): Promise<Item | undefined> {
    const project = this.project();
    const text = titleOrUrl.trim();
    if (!project || !text) return undefined;
    let item: Item;
    try {
      item = await this.enqueue(() =>
        isContentUrl(text) ? this.api.addExisting(project.id, text) : this.api.addDraft(project.id, text),
      );
    } catch (e) {
      this.hooks.failed(message(e), true);
      return undefined;
    }
    const existing = project.items.findIndex((i) => i.id === item.id);
    if (existing >= 0) project.items[existing] = item; // adding an issue that is already in the project
    else project.items.push(item);
    this.hooks.changed();
    if (targets.length) await this.moveTo(item, targets);
    return item;
  }

  private async run(apply: () => Undo, remote: () => Promise<void>): Promise<boolean> {
    const undo = apply();
    this.hooks.changed();
    try {
      await this.enqueue(remote);
      return true;
    } catch (e) {
      undo();
      this.hooks.changed();
      this.hooks.failed(message(e), true);
      return false;
    }
  }
}

function setLocal(item: Item, fieldId: string, value: FieldValue | undefined): Undo {
  const had = Object.prototype.hasOwnProperty.call(item.values, fieldId);
  const before = item.values[fieldId];
  if (value) item.values[fieldId] = value;
  else delete item.values[fieldId];
  return () => {
    if (had) item.values[fieldId] = before;
    else delete item.values[fieldId];
  };
}

/** Move an item in the project's manual order so it follows afterId (null = first). */
export function moveLocal(project: Project, item: Item, afterId: string | null): Undo {
  const before = [...project.items];
  const rest = project.items.filter((i) => i !== item);
  const at = afterId === null ? 0 : rest.findIndex((i) => i.id === afterId) + 1;
  if (afterId !== null && at === 0) return () => undefined; // unknown anchor: leave order alone
  rest.splice(at, 0, item);
  project.items.splice(0, project.items.length, ...rest);
  return () => project.items.splice(0, project.items.length, ...before);
}

function sameValue(a: FieldValue | undefined, b: FieldValue | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
