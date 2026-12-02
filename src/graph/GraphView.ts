import { ItemView, Keymap, Notice, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type GitHubProjectsPlugin from "../main";
import type { Project } from "../model";
import { parseProjectUrl } from "../github/projectUrl";
import { compileFilter } from "../views/filter";
import { localIsoDate } from "../views/values";
import { openNote } from "../links/linksUi";
import { blockedNodes, buildGraph, isOpen, type EdgeKind, type Graph, type GraphNode } from "./graphModel";
import { DEFAULT_LAYOUT, layoutGraph } from "./graphLayout";
import { colorOf, colorTargets, type ColorTarget } from "./graphColors";

export const VIEW_TYPE_GRAPH = "github-projects-graph";

const SVG_NS = "http://www.w3.org/2000/svg";
const O = DEFAULT_LAYOUT;

interface State {
  url?: string;
  colorBy?: string;
  kinds?: EdgeKind[];
  outside?: boolean;
  connectedOnly?: boolean;
}

const KIND_LABELS: Record<EdgeKind, string> = {
  parent: "Sub-issues",
  blocks: "Blocked by",
  closes: "Linked PRs",
};

/**
 * The project's work as a left-to-right graph: parents before their sub-issues, blockers
 * before what they block, pull requests before the issues they close. Nodes are colored by
 * any field; open items waiting on an open blocker are outlined.
 */
export class GraphView extends ItemView {
  private url = "";
  private project?: Project;
  private viewer = "";
  private error?: string;
  private loading = false;
  private colorBy = "Status";
  private kinds = new Set<EdgeKind>(["parent", "blocks", "closes"]);
  private outside = true;
  private connectedOnly = true;
  private filter = "";
  private view = { x: 20, y: 20, k: 1 };
  private canvas?: SVGSVGElement;
  private world?: SVGGElement;
  private size = { width: 0, height: 0 };

  constructor(leaf: WorkspaceLeaf, private readonly plugin: GitHubProjectsPlugin) {
    super(leaf);
  }

  get projectUrl(): string {
    return this.url;
  }

  getViewType(): string {
    return VIEW_TYPE_GRAPH;
  }

  getDisplayText(): string {
    return this.project ? `${this.project.title}: graph` : "GitHub project graph";
  }

  getIcon(): string {
    return "git-fork";
  }

  getState(): Record<string, unknown> {
    return { url: this.url, colorBy: this.colorBy, kinds: [...this.kinds], outside: this.outside, connectedOnly: this.connectedOnly };
  }

  async setState(state: State, result: ViewStateResult): Promise<void> {
    const changed = state.url !== this.url;
    this.url = state.url ?? "";
    if (state.colorBy !== undefined) this.colorBy = state.colorBy;
    if (Array.isArray(state.kinds)) this.kinds = new Set(state.kinds);
    if (typeof state.outside === "boolean") this.outside = state.outside;
    if (typeof state.connectedOnly === "boolean") this.connectedOnly = state.connectedOnly;
    await super.setState(state, result);
    if (changed) {
      this.project = undefined;
      await this.loadProject(false);
    } else this.render();
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  /** The board (or note sync) loaded a newer copy of the project: redraw with it. */
  projectUpdated(project: Project): void {
    const first = !this.project || !this.canvas?.isConnected;
    this.project = project;
    this.error = undefined;
    if (first) this.render();
    else this.renderGraph(false);
  }

  /** Use a project already loaded by a board or note sync; otherwise (or when asked) fetch it. */
  async loadProject(fresh: boolean): Promise<void> {
    const ref = parseProjectUrl(this.url);
    if (!ref) {
      this.error = "No project selected.";
      this.render();
      return;
    }
    const loaded = this.plugin.loadedProjects().find((p) => p.url === this.url);
    if (loaded && !fresh) {
      this.project = loaded.project;
      this.error = undefined;
      this.render();
      return;
    }
    const board = this.plugin.projectViews().find((v) => v.projectUrl === this.url);
    this.loading = true;
    this.render();
    try {
      if (board) {
        // Refreshing the open board refreshes this graph too, and keeps the two in step.
        await board.reload();
        this.project = board.currentProject ?? this.project;
      } else {
        const result = await this.plugin.client().loadProject(ref);
        this.project = result.project;
        this.viewer = result.viewer;
      }
      this.error = undefined;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("ghp-graph-root");

    const header = root.createDiv({ cls: "ghp-graph-header" });
    const title = header.createEl("h3", { cls: "ghp-title" });
    if (this.project) title.createEl("a", { text: this.project.title, href: this.project.url });
    else title.setText("GitHub project graph");

    const refresh = header.createEl("button", { cls: "clickable-icon ghp-refresh", attr: { "aria-label": "Refresh" } });
    setIcon(refresh, "refresh-cw");
    if (this.loading) refresh.addClass("ghp-spinning");
    refresh.onclick = () => void this.loadProject(true);

    const fit = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Fit to view" } });
    setIcon(fit, "maximize");
    fit.onclick = () => this.fit();

    if (this.error) root.createDiv({ cls: "ghp-error", text: this.error });
    if (!this.project) {
      if (this.loading) root.createDiv({ cls: "ghp-empty", text: "Loading project…" });
      return;
    }

    const targets = colorTargets(this.project);
    const controls = root.createDiv({ cls: "ghp-graph-controls" });
    const colorLabel = controls.createEl("label", { cls: "ghp-graph-control" });
    colorLabel.createSpan({ text: "Color by " });
    const select = colorLabel.createEl("select", { cls: "dropdown" });
    select.createEl("option", { text: "Nothing", value: "" });
    for (const t of targets) select.createEl("option", { text: titleCase(t.name), value: t.name });
    if (!targets.some((t) => t.name === this.colorBy)) this.colorBy = targets[0]?.name ?? "";
    select.value = this.colorBy;
    select.onchange = () => {
      this.colorBy = select.value;
      this.app.workspace.requestSaveLayout();
      this.renderGraph(false);
    };

    for (const kind of Object.keys(KIND_LABELS) as EdgeKind[]) {
      this.toggle(controls, KIND_LABELS[kind], this.kinds.has(kind), (on) => {
        if (on) this.kinds.add(kind);
        else this.kinds.delete(kind);
      }, `ghp-edge-key ghp-edge-${kind}`);
    }
    this.toggle(controls, "Issues not on the project", this.outside, (on) => (this.outside = on));
    this.toggle(controls, "Only linked items", this.connectedOnly, (on) => (this.connectedOnly = on));

    const input = controls.createEl("input", {
      type: "search",
      cls: "ghp-quick-filter",
      attr: { placeholder: "Filter, e.g. status:Todo,\"In Progress\" -is:closed" },
    });
    input.value = this.filter;
    input.oninput = () => {
      this.filter = input.value;
      this.renderGraph(false);
    };

    root.createDiv({ cls: "ghp-graph-notes" });
    const canvasEl = root.createDiv({ cls: "ghp-graph-canvas" });
    this.canvas = canvasEl.createSvg("svg", { cls: "ghp-graph-svg" });
    this.attachPanZoom(this.canvas);
    root.createDiv({ cls: "ghp-graph-legend" });
    this.renderGraph(true);
  }

  private toggle(parent: HTMLElement, text: string, on: boolean, set: (on: boolean) => void, keyCls?: string): void {
    const label = parent.createEl("label", { cls: "ghp-graph-control" });
    const box = label.createEl("input", { type: "checkbox" });
    box.checked = on;
    if (keyCls) label.createSpan({ cls: keyCls });
    label.createSpan({ text });
    box.onchange = () => {
      set(box.checked);
      this.app.workspace.requestSaveLayout();
      this.renderGraph(false);
    };
  }

  private currentGraph(project: Project): { graph: Graph; ignored: string[] } {
    const compiled = compileFilter(this.filter, { fields: project.fields, viewer: this.viewer, today: localIsoDate(new Date()) });
    const items = project.items.filter(compiled.test);
    const graph = buildGraph(project, items, { kinds: this.kinds, outside: this.outside, connectedOnly: this.connectedOnly });
    return { graph, ignored: compiled.unsupported };
  }

  private renderGraph(refit: boolean): void {
    const svg = this.canvas;
    const project = this.project;
    if (!svg || !project) return;
    const notes = this.contentEl.querySelector<HTMLElement>(".ghp-graph-notes");
    const { graph, ignored } = this.currentGraph(project);
    const hasRelations = project.items.some((i) => i.relations);

    notes?.empty();
    if (ignored.length) notes?.createDiv({ cls: "ghp-warning", text: `Ignored filter terms: ${ignored.join(" ")}` });
    if (!hasRelations && project.items.length) {
      notes?.createDiv({
        cls: "ghp-warning",
        text: "GitHub didn't report sub-issues or dependencies for this project (older GitHub servers don't have them).",
      });
    } else if (!graph.nodes.length) {
      notes?.createDiv({
        cls: "ghp-empty",
        text: this.connectedOnly
          ? "No sub-issues, dependencies or linked pull requests among these items. Untick “Only linked items” to see them all."
          : "No items match.",
      });
    }

    while (svg.firstChild) svg.removeChild(svg.firstChild);
    this.defineMarkers(svg);
    const world = svgEl("g", { class: "ghp-graph-world" });
    svg.appendChild(world);
    this.world = world;

    const layout = layoutGraph(
      graph.nodes.map((n) => n.id),
      graph.edges,
    );
    this.size = { width: layout.width, height: layout.height };
    const target = colorTargets(project).find((t) => t.name === this.colorBy);
    const blocked = blockedNodes(graph);

    const edgeLayer = svgEl("g", { class: "ghp-graph-edges" });
    const nodeLayer = svgEl("g", { class: "ghp-graph-nodes" });
    world.append(edgeLayer, nodeLayer);

    const neighbours = new Map<string, Set<string>>();
    const edgeEls: { el: SVGPathElement; from: string; to: string }[] = [];
    for (const e of graph.edges) {
      const a = layout.pos.get(e.from);
      const b = layout.pos.get(e.to);
      if (!a || !b) continue;
      const path = svgEl("path", { class: `ghp-graph-edge ghp-edge-${e.kind}`, d: edgePath(a, b), "marker-end": `url(#ghp-arrow-${e.kind})` });
      edgeLayer.appendChild(path);
      edgeEls.push({ el: path, from: e.from, to: e.to });
      (neighbours.get(e.from) ?? neighbours.set(e.from, new Set()).get(e.from)!).add(e.to);
      (neighbours.get(e.to) ?? neighbours.set(e.to, new Set()).get(e.to)!).add(e.from);
    }

    const nodeEls = new Map<string, SVGGElement>();
    for (const n of graph.nodes) {
      const p = layout.pos.get(n.id);
      if (!p) continue;
      const g = this.renderNode(n, p, target, blocked.has(n.id));
      nodeLayer.appendChild(g);
      nodeEls.set(n.id, g);
      g.addEventListener("mouseenter", () => {
        svg.classList.add("is-focusing");
        const near = neighbours.get(n.id) ?? new Set();
        g.classList.add("is-near");
        for (const id of near) nodeEls.get(id)?.classList.add("is-near");
        for (const ed of edgeEls) if (ed.from === n.id || ed.to === n.id) ed.el.classList.add("is-near");
      });
      g.addEventListener("mouseleave", () => {
        svg.classList.remove("is-focusing");
        svg.querySelectorAll(".is-near").forEach((el) => el.classList.remove("is-near"));
      });
    }

    this.renderLegend(target, graph);
    if (refit) window.requestAnimationFrame(() => this.fit());
    else this.applyTransform();
  }

  private renderNode(n: GraphNode, p: { x: number; y: number }, target: ColorTarget | undefined, isBlocked: boolean): SVGGElement {
    const cls = ["ghp-graph-node"];
    if (!isOpen(n)) cls.push("is-done");
    if (!n.item) cls.push("is-outside");
    if (isBlocked) cls.push("is-blocked");
    const g = svgEl("g", { class: cls.join(" "), transform: `translate(${p.x},${p.y})` });
    g.appendChild(svgEl("rect", { class: "ghp-graph-box", width: O.nodeWidth, height: O.nodeHeight, rx: 6 }));
    const color = n.item && target ? colorOf(target, n.item) : undefined;
    const bar = svgEl("rect", { class: "ghp-graph-bar", width: 6, height: O.nodeHeight, rx: 3 });
    if (color) bar.style.fill = color;
    g.appendChild(bar);

    const title = svgEl("text", { class: "ghp-graph-title", x: 14, y: 21 });
    title.textContent = truncate(n.title, 30);
    g.appendChild(title);
    const meta = [n.label, n.state ? n.state.toLowerCase() : n.item?.type === "DRAFT_ISSUE" ? "draft" : ""];
    if (isBlocked) meta.push("blocked");
    if (!n.item) meta.push("not on project");
    const sub = svgEl("text", { class: "ghp-graph-meta", x: 14, y: 40 });
    sub.textContent = meta.filter(Boolean).join(" · ");
    g.appendChild(sub);

    const tip = svgEl("title", {});
    const value = n.item && target ? target.valueOf(n.item) : undefined;
    tip.textContent = [n.title, n.label, value ? `${titleCase(target!.name)}: ${value}` : ""].filter(Boolean).join("\n");
    g.appendChild(tip);

    g.addEventListener("click", (e) => this.openNode(n, e));
    return g;
  }

  /** Click: the item's note, else its board dialog, else GitHub. Ctrl/Cmd-click always opens GitHub. */
  private openNode(n: GraphNode, e: MouseEvent): void {
    if (this.dragged) return;
    if (!Keymap.isModEvent(e) && n.item) {
      const note = this.plugin.links.itemNote(n.item.id, n.id);
      if (note) return openNote(this.app, note, e);
      if (this.plugin.editItem(this.url, n.item.id)) return;
    }
    if (n.url) window.open(n.url);
    else new Notice("This item has no note or GitHub page yet.");
  }

  private renderLegend(target: ColorTarget | undefined, graph: Graph): void {
    const legend = this.contentEl.querySelector<HTMLElement>(".ghp-graph-legend");
    if (!legend) return;
    legend.empty();
    if (!target) return;
    const used = new Set(graph.nodes.map((n) => (n.item ? target.valueOf(n.item)?.toLowerCase() : undefined)));
    for (const v of target.values) {
      if (!used.has(v.value.toLowerCase())) continue;
      const chip = legend.createSpan({ cls: "ghp-graph-legend-item" });
      chip.createSpan({ cls: "ghp-graph-swatch" }).style.background = v.color;
      chip.createSpan({ text: v.value });
    }
  }

  private defineMarkers(svg: SVGSVGElement): void {
    const defs = svgEl("defs", {});
    for (const kind of Object.keys(KIND_LABELS)) {
      const m = svgEl("marker", {
        id: `ghp-arrow-${kind}`,
        viewBox: "0 0 10 10",
        refX: 9,
        refY: 5,
        markerWidth: 7,
        markerHeight: 7,
        orient: "auto-start-reverse",
      });
      m.appendChild(svgEl("path", { d: "M 0 0 L 10 5 L 0 10 z", class: `ghp-arrow ghp-edge-${kind}` }));
      defs.appendChild(m);
    }
    svg.appendChild(defs);
  }

  /* ---------- pan and zoom ---------- */

  private dragged = false;

  private attachPanZoom(svg: SVGSVGElement): void {
    let start: { x: number; y: number; vx: number; vy: number } | undefined;
    svg.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      start = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y };
      this.dragged = false;
    });
    svg.addEventListener("pointermove", (e) => {
      if (!start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!this.dragged && Math.hypot(dx, dy) < 4) return;
      if (!this.dragged) svg.setPointerCapture(e.pointerId);
      this.dragged = true;
      svg.classList.add("is-panning");
      this.view.x = start.vx + dx;
      this.view.y = start.vy + dy;
      this.applyTransform();
    });
    const end = () => {
      start = undefined;
      svg.classList.remove("is-panning");
      // Let the click that ends a drag see `dragged`, then reset.
      window.setTimeout(() => (this.dragged = false), 0);
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    svg.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = svg.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const k = clamp(this.view.k * Math.exp(-e.deltaY * 0.0015), 0.15, 3);
        this.view.x = mx - ((mx - this.view.x) * k) / this.view.k;
        this.view.y = my - ((my - this.view.y) * k) / this.view.k;
        this.view.k = k;
        this.applyTransform();
      },
      { passive: false },
    );
  }

  private fit(): void {
    const svg = this.canvas;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const pad = 24;
    if (!rect.width || !this.size.width) {
      this.view = { x: pad, y: pad, k: 1 };
    } else {
      const k = clamp(Math.min((rect.width - pad * 2) / this.size.width, (rect.height - pad * 2) / this.size.height), 0.15, 1);
      this.view = {
        k,
        x: (rect.width - this.size.width * k) / 2,
        y: Math.max(pad, (rect.height - this.size.height * k) / 2),
      };
    }
    this.applyTransform();
  }

  private applyTransform(): void {
    this.world?.setAttribute("transform", `translate(${this.view.x},${this.view.y}) scale(${this.view.k})`);
  }
}

function edgePath(a: { x: number; y: number }, b: { x: number; y: number }): string {
  const x1 = a.x + O.nodeWidth;
  const y1 = a.y + O.nodeHeight / 2;
  const x2 = b.x;
  const y2 = b.y + O.nodeHeight / 2;
  if (x2 > x1) {
    const dx = Math.max(30, (x2 - x1) / 2);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  }
  // A link that points back (a dependency cycle): loop around below the boxes.
  const drop = Math.max(y1, y2) + O.nodeHeight;
  return `M ${x1} ${y1} C ${x1 + 60} ${drop}, ${x2 - 60} ${drop}, ${x2} ${y2}`;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = activeDocument.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
