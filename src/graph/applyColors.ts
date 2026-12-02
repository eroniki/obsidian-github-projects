import { normalizePath, type App } from "obsidian";
import { mergeColorGroups, type GraphColorGroup } from "./graphColors";

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Write color groups into Obsidian's graph settings. The graph core plugin keeps its options in
 * memory and open graph views keep their own copy, so all three are updated where they exist.
 * Returns false when an open graph couldn't be updated in place (reopening it shows the colors).
 */
export async function applyGraphColors(app: App, ours: GraphColorGroup[], prefix: string): Promise<boolean> {
  const path = normalizePath(`${app.vault.configDir}/graph.json`);
  let options: Record<string, unknown> = {};
  try {
    if (await app.vault.adapter.exists(path)) options = JSON.parse(await app.vault.adapter.read(path)) ?? {};
  } catch {
    options = {};
  }
  const live = (app as any).internalPlugins?.getPluginById?.("graph")?.instance?.options;
  const current = live && typeof live === "object" && Array.isArray(live.colorGroups) ? live.colorGroups : options.colorGroups;
  const groups = mergeColorGroups(current, ours, prefix);

  options.colorGroups = groups;
  await app.vault.adapter.write(path, JSON.stringify(options, null, 2));
  if (live && typeof live === "object") live.colorGroups = groups;

  let updated = true;
  for (const leaf of [...app.workspace.getLeavesOfType("graph"), ...app.workspace.getLeavesOfType("localgraph")]) {
    const engine = (leaf.view as any)?.dataEngine;
    if (typeof engine?.setOptions === "function" && typeof engine?.getOptions === "function") {
      try {
        engine.setOptions({ ...engine.getOptions(), colorGroups: groups });
        continue;
      } catch {
        // fall through
      }
    }
    updated = false;
  }
  return updated;
}
