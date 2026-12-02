import type { Item, Project } from "../model";
import { fieldTag, taggableFields } from "../sync/graphFields";

/** GitHub's single-select option colors, as hex. */
export const GITHUB_COLORS: Record<string, string> = {
  GRAY: "#9198a1",
  BLUE: "#4493f8",
  GREEN: "#3fb950",
  YELLOW: "#d29922",
  ORANGE: "#db6d28",
  RED: "#f85149",
  PINK: "#db61a2",
  PURPLE: "#ab7df8",
};

/** For values without a color of their own (iterations, people, labels). */
const PALETTE = ["BLUE", "GREEN", "PURPLE", "ORANGE", "PINK", "YELLOW", "RED", "GRAY"].map((c) => GITHUB_COLORS[c]);

const STATE_COLORS: Record<string, string> = {
  open: GITHUB_COLORS.GREEN,
  closed: GITHUB_COLORS.PURPLE,
  merged: GITHUB_COLORS.PURPLE,
};

export interface ColorValue {
  value: string;
  color: string;
}

/** Something the graph can be colored by: a field, or assignee, label, state, type. */
export interface ColorTarget {
  name: string;
  values: ColorValue[];
  /** The value an item has for this target (the first one, for assignees and labels). */
  valueOf: (item: Item) => string | undefined;
}

/** The color an item gets under a target. */
export function colorOf(target: ColorTarget, item: Item): string | undefined {
  const v = target.valueOf(item)?.toLowerCase();
  return v === undefined ? undefined : target.values.find((x) => x.value.toLowerCase() === v)?.color;
}

/** What a project's notes can be colored by, with a color for each value. */
export function colorTargets(project: Project): ColorTarget[] {
  const out: ColorTarget[] = [];
  for (const field of taggableFields(project)) {
    if (field.options) {
      out.push({
        name: field.name,
        values: field.options.map((o, i) => ({ value: o.name, color: GITHUB_COLORS[o.color ?? ""] ?? PALETTE[i % PALETTE.length] })),
        valueOf: (item) => {
          const v = item.values[field.id];
          return v?.kind === "singleSelect" ? v.name : undefined;
        },
      });
    } else if (field.iterations) {
      // Newest sprints first, so they get the strongest colors.
      const its = [...field.iterations].reverse();
      out.push({
        name: field.name,
        values: its.map((it, i) => ({ value: it.title, color: PALETTE[i % PALETTE.length] })),
        valueOf: (item) => {
          const v = item.values[field.id];
          return v?.kind === "iteration" ? v.title : undefined;
        },
      });
    }
  }
  const distinct = (pick: (i: Project["items"][number]) => string[]) =>
    [...new Set(project.items.flatMap(pick))].sort((a, b) => a.localeCompare(b));
  const cycle = (values: string[]): ColorValue[] => values.map((value, i) => ({ value, color: PALETTE[i % PALETTE.length] }));
  const assignees = distinct((i) => i.assignees);
  if (assignees.length) out.push({ name: "assignee", values: cycle(assignees), valueOf: (i) => i.assignees[0] });
  const labels = distinct((i) => i.labels);
  if (labels.length) out.push({ name: "label", values: cycle(labels), valueOf: (i) => i.labels[0] });
  const states = distinct((i) => (i.state ? [i.state.toLowerCase()] : []));
  if (states.length) {
    out.push({
      name: "state",
      values: states.map((s, i) => ({ value: s, color: STATE_COLORS[s] ?? PALETTE[i % PALETTE.length] })),
      valueOf: (i) => i.state?.toLowerCase(),
    });
  }
  return out;
}

/** One color group in Obsidian's graph settings (.obsidian/graph.json). */
export interface GraphColorGroup {
  query: string;
  color: { a: number; rgb: number };
}

export function hexToRgb(hex: string): number {
  return parseInt(hex.replace("#", ""), 16);
}

/** Color groups for a target: one tag query per value. */
export function colorGroups(prefix: string, target: ColorTarget): GraphColorGroup[] {
  const out: GraphColorGroup[] = [];
  for (const v of target.values) {
    const tag = fieldTag(prefix, target.name, v.value);
    if (tag) out.push({ query: `tag:#${tag}`, color: { a: 1, rgb: hexToRgb(v.color) } });
  }
  return out;
}

/**
 * Put our groups first (the graph uses the first group that matches) and drop the ones we added
 * before, keeping every group the user made themselves.
 */
export function mergeColorGroups(existing: unknown, ours: GraphColorGroup[], prefix: string): GraphColorGroup[] {
  const mine = (g: GraphColorGroup) => typeof g?.query === "string" && g.query.startsWith(`tag:#${prefix}/`);
  const kept = Array.isArray(existing) ? (existing as GraphColorGroup[]).filter((g) => !mine(g)) : [];
  return [...ours, ...kept];
}
