import type { Field, Item, Project, View } from "../model";
import { compileFilter, type CompiledFilter, type FilterContext } from "./filter";
import { compareByField, customValue, displayValue, isEmpty } from "./values";

export interface Group {
  key: string;
  title: string;
  color?: string;
  items: Item[];
}

export interface ViewResult {
  items: Item[];
  filter: CompiledFilter;
}

export const fieldById = (project: Project, id: string) => project.fields.find((f) => f.id === id);

/** Filter and sort the project's items the way a saved view would. */
export function applyView(project: Project, view: View, ctx: Omit<FilterContext, "fields">, extraFilter = ""): ViewResult {
  const filter = compileFilter([view.filter, extraFilter].filter(Boolean).join(" "), { ...ctx, fields: project.fields });
  const items = project.items.filter(filter.test);
  const sorts = view.sortBy
    .map((s) => ({ field: fieldById(project, s.fieldId), dir: s.direction === "DESC" ? -1 : 1 }))
    .filter((s): s is { field: Field; dir: number } => !!s.field);
  if (sorts.length) {
    // Array.prototype.sort is stable, so unsorted ties keep GitHub's manual order.
    items.sort((a, b) => {
      for (const s of sorts) {
        const ea = isEmpty(a, s.field);
        const eb = isEmpty(b, s.field);
        if (ea !== eb) return ea ? 1 : -1; // empties last regardless of direction
        const d = compareByField(a, b, s.field) * s.dir;
        if (d !== 0) return d;
      }
      return 0;
    });
  }
  return { items, filter };
}

/** The field a board view uses for its columns (falls back to "Status", then the first single select). */
export function boardColumnField(project: Project, view: View): Field | undefined {
  const explicit = view.verticalGroupBy.map((id) => fieldById(project, id)).find(Boolean);
  if (explicit) return explicit;
  const selects = project.fields.filter((f) => f.dataType === "SINGLE_SELECT");
  return selects.find((f) => f.name.toLowerCase() === "status") ?? selects[0];
}

/**
 * Split items into ordered groups by a field. Select options and iterations keep GitHub's order,
 * other values are sorted; the "No <field>" group comes first as on GitHub.
 * When includeEmptyGroups is true (board columns), every option gets a column even with no items.
 */
export function groupItems(items: Item[], field: Field | undefined, includeEmptyGroups = false): Group[] {
  if (!field) return [{ key: "__all__", title: "Items", items: [...items] }];

  const none: Group = { key: "__none__", title: `No ${field.name}`, items: [] };
  const groups = new Map<string, Group>();

  if (field.options) {
    for (const o of field.options) groups.set(o.id, { key: o.id, title: o.name, color: o.color, items: [] });
  } else if (field.iterations) {
    for (const it of field.iterations) {
      if (!it.completed || !includeEmptyGroups) groups.set(it.id, { key: it.id, title: it.title, items: [] });
    }
  }

  for (const item of items) {
    if (isEmpty(item, field)) {
      none.items.push(item);
      continue;
    }
    const v = customValue(item, field);
    const key =
      v?.kind === "singleSelect" ? v.optionId : v?.kind === "iteration" ? v.iterationId : displayValue(item, field);
    let g = groups.get(key);
    if (!g) {
      const title = v?.kind === "iteration" ? v.title : displayValue(item, field);
      g = { key, title, items: [] };
      groups.set(key, g);
    }
    g.items.push(item);
  }

  let ordered = [...groups.values()];
  if (!field.options && !field.iterations) {
    ordered.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }));
  } else if (field.iterations) {
    const idx = new Map(field.iterations.map((it, i) => [it.id, i]));
    ordered.sort((a, b) => (idx.get(a.key) ?? 1e9) - (idx.get(b.key) ?? 1e9));
  }
  if (!includeEmptyGroups) ordered = ordered.filter((g) => g.items.length > 0);
  const result = [none, ...ordered];
  return includeEmptyGroups ? result.filter((g) => g !== none || g.items.length > 0) : result.filter((g) => g.items.length > 0);
}

/** Fields shown as table columns or card details, in the view's order. */
export function visibleFields(project: Project, view: View): Field[] {
  const listed = view.visibleFields.map((id) => fieldById(project, id)).filter((f): f is Field => !!f);
  if (listed.length) {
    const title = listed.find((f) => f.dataType === "TITLE");
    return title ? [title, ...listed.filter((f) => f !== title)] : listed;
  }
  return project.fields.filter((f) => ["TITLE", "ASSIGNEES", "SINGLE_SELECT", "ITERATION", "DATE", "NUMBER", "TEXT", "LABELS"].includes(f.dataType));
}
