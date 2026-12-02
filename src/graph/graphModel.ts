import type { IssueRef, Item, Project } from "../model";
import { itemKey } from "../links/refs";

export type EdgeKind = "parent" | "blocks" | "closes";

export interface GraphNode {
  id: string;
  title: string;
  /** "app#12", or empty for drafts. */
  label: string;
  /** The project item; missing for issues that aren't on the project. */
  item?: Item;
  ref?: IssueRef;
  state?: string;
  url?: string;
}

/** Edges point the way work flows: parent → sub-issue, blocker → blocked, pull request → issue it closes. */
export interface GraphEdge {
  from: string;
  to: string;
  kind: EdgeKind;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphOptions {
  kinds: Set<EdgeKind>;
  /** Show issues outside the project (another repo's blocker, a parent not on the board). */
  outside: boolean;
  /** Hide items with no edges. */
  connectedOnly: boolean;
}

export const nodeId = (repository: string | undefined, number: number | undefined, fallback: string): string =>
  itemKey(repository, number) ?? fallback;

function shortLabel(repository: string | undefined, number: number | undefined): string {
  if (!repository || !number) return "";
  return `${repository.split("/")[1]}#${number}`;
}

/** Build the dependency graph for the given (already filtered) items. */
export function buildGraph(project: Project, items: Item[], opts: GraphOptions): Graph {
  const nodes = new Map<string, GraphNode>();
  const inProject = new Map<string, Item>();
  for (const i of project.items) inProject.set(nodeId(i.repository, i.number, i.id), i);

  for (const item of items) {
    const id = nodeId(item.repository, item.number, item.id);
    nodes.set(id, { id, title: item.title, label: shortLabel(item.repository, item.number), item, state: item.state, url: item.url });
  }

  const edges = new Map<string, GraphEdge>();
  const touch = (ref: IssueRef): string | undefined => {
    const id = nodeId(ref.repository, ref.number, ref.url ?? ref.title);
    if (nodes.has(id)) return id;
    // On the project but filtered out: leave it out. Not on the project: show it only if asked.
    if (inProject.has(id) || !opts.outside) return undefined;
    nodes.set(id, { id, title: ref.title, label: shortLabel(ref.repository, ref.number), ref, state: ref.state, url: ref.url });
    return id;
  };
  const add = (from: string | undefined, to: string | undefined, kind: EdgeKind) => {
    if (!from || !to || from === to || !opts.kinds.has(kind)) return;
    edges.set(`${kind}:${from}>${to}`, { from, to, kind });
  };

  for (const item of items) {
    const r = item.relations;
    if (!r) continue;
    const self = nodeId(item.repository, item.number, item.id);
    if (opts.kinds.has("parent")) {
      if (r.parent) add(touch(r.parent), self, "parent");
      for (const s of r.subIssues) add(self, touch(s), "parent");
    }
    if (opts.kinds.has("blocks")) {
      for (const b of r.blockedBy) add(touch(b), self, "blocks");
      for (const b of r.blocking) add(self, touch(b), "blocks");
    }
    if (opts.kinds.has("closes")) {
      for (const l of r.linked) {
        if (item.type === "PULL_REQUEST") add(self, touch(l), "closes");
        else add(touch(l), self, "closes");
      }
    }
  }

  let nodeList = [...nodes.values()];
  const edgeList = [...edges.values()];
  if (opts.connectedOnly) {
    const linked = new Set(edgeList.flatMap((e) => [e.from, e.to]));
    nodeList = nodeList.filter((n) => linked.has(n.id));
  }
  return { nodes: nodeList, edges: edgeList };
}

/** Open items that wait on at least one open blocker. */
export function blockedNodes(graph: Graph): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Set<string>();
  for (const e of graph.edges) {
    if (e.kind !== "blocks") continue;
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (from && to && isOpen(from) && isOpen(to)) out.add(to.id);
  }
  return out;
}

export function isOpen(n: GraphNode): boolean {
  return !n.state || n.state.toUpperCase() === "OPEN";
}
