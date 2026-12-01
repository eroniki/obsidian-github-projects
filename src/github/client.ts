import type { Project } from "../model";
import { normalizeProject } from "./normalize";
import { PROJECT_ITEMS_QUERY, projectMetaQuery } from "./queries";
import type { ProjectRef } from "./projectUrl";

export interface HttpResponse {
  status: number;
  json: unknown;
}

/** Minimal POST transport so the client can run inside Obsidian (requestUrl) or in tests. */
export type Transport = (url: string, body: string, headers: Record<string, string>) => Promise<HttpResponse>;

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

const MAX_ITEM_PAGES = 50; // 5,000 items is well above the per-project cap of 1,200 (or 50k on newer plans)

export class GitHubClient {
  constructor(
    private readonly token: string,
    private readonly transport: Transport,
    private readonly endpoint = "https://api.github.com/graphql",
  ) {}

  async graphql<T = any>(query: string, variables: Record<string, unknown>): Promise<T> {
    if (!this.token) throw new GitHubError("No GitHub token set. Add one in the plugin settings.");
    const res = await this.transport(this.endpoint, JSON.stringify({ query, variables }), {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
      Accept: "application/vnd.github+json",
    });
    const body = res.json as { data?: T; errors?: { message: string }[]; message?: string };
    if (res.status === 401) throw new GitHubError("GitHub rejected the token (401). Check it in settings.", 401);
    if (res.status >= 400) throw new GitHubError(body?.message ?? `GitHub returned HTTP ${res.status}`, res.status);
    if (body?.errors?.length) throw new GitHubError(body.errors.map((e) => e.message).join("; "));
    if (!body?.data) throw new GitHubError("Empty response from GitHub");
    return body.data;
  }

  async loadProject(ref: ProjectRef): Promise<LoadedProject> {
    const meta = await this.graphql(projectMetaQuery(ref), { owner: ref.owner, number: ref.number });
    const rawProject = meta?.owner?.projectV2;
    if (!rawProject) {
      throw new GitHubError(
        `Project ${ref.owner}#${ref.number} not found. Check the URL and that your token has the "project" (or "read:project") scope.`,
      );
    }
    const items: unknown[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_ITEM_PAGES; page++) {
      const data: any = await this.graphql(PROJECT_ITEMS_QUERY, { id: rawProject.id, after });
      const conn = data?.node?.items;
      items.push(...(conn?.nodes ?? []).filter(Boolean));
      if (!conn?.pageInfo?.hasNextPage) break;
      after = conn.pageInfo.endCursor;
    }
    return { project: normalizeProject(rawProject, items), viewer: meta?.viewer?.login ?? "" };
  }
}
