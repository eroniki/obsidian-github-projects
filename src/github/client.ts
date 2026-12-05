import type { Item, ItemType, Project } from "../model";
import { normalizeItem, normalizeProject } from "./normalize";
import {
  ADD_DRAFT,
  ADD_EXISTING,
  ARCHIVE_ITEM,
  CLEAR_FIELD_VALUE,
  itemQuery,
  MOVE_ITEM,
  projectItemsQuery,
  projectMetaQuery,
  RESOLVE_CONTENT,
  UNARCHIVE_ITEM,
  UPDATE_DRAFT_TITLE,
  UPDATE_FIELD_VALUE,
  UPDATE_ISSUE_TITLE,
  UPDATE_PR_TITLE,
} from "./queries";
import type { ProjectRef } from "./projectUrl";
import type {
  AddDraftData,
  AddExistingData,
  ItemData,
  ProjectItemsData,
  ProjectMetaData,
  RawItem,
  ResolveContentData,
} from "./raw";

export interface HttpResponse {
  status: number;
  json: unknown;
  /** Response headers. Only the rate limit ones (retry-after, x-ratelimit-*) are read, in any case. */
  headers?: Record<string, string>;
}

/** Minimal POST transport so the client can run inside Obsidian (requestUrl) or in tests. */
export type Transport = (url: string, body: string, headers: Record<string, string>) => Promise<HttpResponse>;

/** GitHub's ProjectV2FieldValue input: exactly one key is set. */
export type FieldValueInput =
  | { text: string }
  | { number: number }
  | { date: string }
  | { singleSelectOptionId: string }
  | { iterationId: string };

/** The write operations the editor needs; GitHubClient implements them, tests fake them. */
export interface ProjectApi {
  setFieldValue(projectId: string, itemId: string, fieldId: string, value: FieldValueInput): Promise<void>;
  clearFieldValue(projectId: string, itemId: string, fieldId: string): Promise<void>;
  addDraft(projectId: string, title: string): Promise<Item>;
  addExisting(projectId: string, url: string): Promise<Item>;
  archive(projectId: string, itemId: string): Promise<void>;
  unarchive(projectId: string, itemId: string): Promise<void>;
  move(projectId: string, itemId: string, afterId: string | null): Promise<void>;
  setTitle(type: ItemType, contentId: string, title: string): Promise<void>;
}

export class GitHubError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "GitHubError";
  }
}

export interface LoadedProject {
  project: Project;
  viewer: string;
}

/** Retries after GitHub rate limits a request, and the longest wait worth retrying after. */
const RATE_LIMIT_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 10_000;
/** GitHub asks for at least a minute when a secondary rate limit gives no other hint. */
const DEFAULT_LIMIT_WAIT_MS = 60_000;

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  return Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
}

/**
 * How long GitHub asks us to wait before trying again, or undefined when the response is not a rate limit.
 * Follows https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api: Retry-After first,
 * then x-ratelimit-reset when no requests remain, else a minute. GraphQL can also answer 200 with RATE_LIMITED.
 */
export function rateLimitWaitMs(res: HttpResponse, now = Date.now()): number | undefined {
  const body = res.json as { errors?: { type?: string }[]; message?: string } | null;
  const retryAfter = header(res.headers, "retry-after");
  const remaining = header(res.headers, "x-ratelimit-remaining");
  const limited =
    res.status === 429 ||
    (res.status === 403 && (retryAfter !== undefined || remaining === "0" || /rate limit/i.test(body?.message ?? ""))) ||
    (body?.errors ?? []).some((e) => e?.type === "RATE_LIMITED");
  if (!limited) return undefined;
  const seconds = Number(retryAfter);
  if (retryAfter !== undefined && Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const reset = Number(header(res.headers, "x-ratelimit-reset"));
  if (remaining === "0" && Number.isFinite(reset)) return Math.max(0, reset * 1000 - now);
  return DEFAULT_LIMIT_WAIT_MS;
}

function rateLimitMessage(waitMs: number): string {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
  return `GitHub is rate limiting requests. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

const MAX_ITEM_PAGES = 50; // 5,000 items is well above the per-project cap of 1,200 (or 50k on newer plans)

/** GitHub servers without sub-issues or issue dependencies (older Enterprise Server) reject those fields. */
const MISSING_FIELD = /doesn't exist on type|undefinedField|Field '\w+' doesn't exist/i;

/** Set once a server has refused the relation fields, so later loads skip them. Per endpoint. */
const noRelations = new Set<string>();

export class GitHubClient implements ProjectApi {
  constructor(
    private readonly token: string,
    private readonly transport: Transport,
    private readonly endpoint = "https://api.github.com/graphql",
    private readonly sleep: (ms: number) => Promise<void> = wait,
  ) {}

  async graphql<T = unknown>(query: string, variables: Record<string, unknown>): Promise<T> {
    if (!this.token) throw new GitHubError("No GitHub token set. Add one in the plugin settings.");
    const send = () =>
      this.transport(this.endpoint, JSON.stringify({ query, variables }), {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        Accept: "application/vnd.github+json",
      });
    let res = await send();
    // A rate limited request was refused before it ran, so retrying is safe for writes too. Waits longer
    // than a few seconds are not worth holding a view or an edit for: say when to try again instead.
    for (let attempt = 0; ; attempt++) {
      const waitMs = rateLimitWaitMs(res);
      if (waitMs === undefined) break;
      if (attempt >= RATE_LIMIT_RETRIES || waitMs > MAX_RETRY_WAIT_MS) {
        throw new GitHubError(rateLimitMessage(waitMs), res.status === 200 ? undefined : res.status);
      }
      await this.sleep(waitMs);
      res = await send();
    }
    const body = res.json as { data?: T; errors?: { message: string }[]; message?: string };
    if (res.status === 401) throw new GitHubError("GitHub rejected the token (401). Check it in settings.", 401);
    if (res.status >= 400) throw new GitHubError(body?.message ?? `GitHub returned HTTP ${res.status}`, res.status);
    if (body?.errors?.length) throw new GitHubError(body.errors.map((e) => e.message).join("; "));
    if (!body?.data) throw new GitHubError("Empty response from GitHub");
    return body.data;
  }

  async loadProject(ref: ProjectRef): Promise<LoadedProject> {
    const meta = await this.graphql<ProjectMetaData>(projectMetaQuery(ref), { owner: ref.owner, number: ref.number });
    const rawProject = meta?.owner?.projectV2;
    if (!rawProject) {
      throw new GitHubError(
        `Project ${ref.owner}#${ref.number} not found. Check the URL and that your token has the "project" (or "read:project") scope.`,
      );
    }
    const items: RawItem[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_ITEM_PAGES; page++) {
      const data = await this.withRelations((r) =>
        this.graphql<ProjectItemsData>(projectItemsQuery(r), { id: rawProject.id, after }),
      );
      const conn = data?.node?.items;
      items.push(...(conn?.nodes ?? []).filter((n): n is RawItem => n != null));
      if (!conn?.pageInfo?.hasNextPage) break;
      after = conn.pageInfo.endCursor ?? null;
    }
    return { project: normalizeProject(rawProject, items), viewer: meta?.viewer?.login ?? "" };
  }

  /** Run a read with relation fields, falling back to one without them on servers that lack them. */
  private async withRelations<T>(run: (relations: boolean) => Promise<T>): Promise<T> {
    if (noRelations.has(this.endpoint)) return run(false);
    try {
      return await run(true);
    } catch (e) {
      if (!(e instanceof GitHubError) || !MISSING_FIELD.test(e.message)) throw e;
      noRelations.add(this.endpoint);
      return run(false);
    }
  }

  /* ---------- writes ---------- */

  async setFieldValue(projectId: string, itemId: string, fieldId: string, value: FieldValueInput): Promise<void> {
    await this.graphql(UPDATE_FIELD_VALUE, { projectId, itemId, fieldId, value });
  }

  async clearFieldValue(projectId: string, itemId: string, fieldId: string): Promise<void> {
    await this.graphql(CLEAR_FIELD_VALUE, { projectId, itemId, fieldId });
  }

  async addDraft(projectId: string, title: string): Promise<Item> {
    const data = await this.graphql<AddDraftData>(ADD_DRAFT, { projectId, title });
    return this.fetchItem(data?.addProjectV2DraftIssue?.projectItem?.id);
  }

  async addExisting(projectId: string, url: string): Promise<Item> {
    const resolved = await this.graphql<ResolveContentData>(RESOLVE_CONTENT, { url });
    const contentId = resolved?.resource?.id;
    if (!contentId) throw new GitHubError(`Couldn't find an issue or pull request at ${url}`);
    const data = await this.graphql<AddExistingData>(ADD_EXISTING, { projectId, contentId });
    return this.fetchItem(data?.addProjectV2ItemById?.item?.id);
  }

  async archive(projectId: string, itemId: string): Promise<void> {
    await this.graphql(ARCHIVE_ITEM, { projectId, itemId });
  }

  async unarchive(projectId: string, itemId: string): Promise<void> {
    await this.graphql(UNARCHIVE_ITEM, { projectId, itemId });
  }

  async move(projectId: string, itemId: string, afterId: string | null): Promise<void> {
    await this.graphql(MOVE_ITEM, { projectId, itemId, afterId });
  }

  async setTitle(type: ItemType, contentId: string, title: string): Promise<void> {
    const doc = type === "DRAFT_ISSUE" ? UPDATE_DRAFT_TITLE : type === "PULL_REQUEST" ? UPDATE_PR_TITLE : UPDATE_ISSUE_TITLE;
    const vars = type === "DRAFT_ISSUE" ? { draftIssueId: contentId, title } : { id: contentId, title };
    await this.graphql(doc, vars);
  }

  private async fetchItem(id: string | undefined): Promise<Item> {
    if (!id) throw new GitHubError("GitHub didn't return the new item");
    const data = await this.withRelations((r) => this.graphql<ItemData>(itemQuery(r), { id }));
    if (!data?.node) throw new GitHubError("Couldn't load the new item");
    return normalizeItem(data.node);
  }
}
