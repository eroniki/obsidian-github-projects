import type { Field, Item } from "../model";
import { currentRaw } from "../edit/fieldInput";

/**
 * An input for one editable field, pre-filled with the item's value.
 * commit(raw) fires once per real change; cancel() on Escape.
 */
export function createFieldControl(
  parent: HTMLElement,
  field: Field,
  item: Item,
  commit: (raw: string) => void,
  cancel?: () => void,
): HTMLElement {
  const current = currentRaw(item, field);
  let el: HTMLInputElement | HTMLSelectElement;

  if (field.dataType === "SINGLE_SELECT" || field.dataType === "ITERATION") {
    const select = parent.createEl("select", { cls: "dropdown ghp-control" });
    select.createEl("option", { text: "—", value: "" });
    if (field.options) {
      for (const o of field.options) select.createEl("option", { text: o.name, value: o.id });
    } else {
      for (const it of field.iterations ?? []) {
        if (it.completed && it.id !== current) continue;
        select.createEl("option", { text: `${it.title} (${it.startDate})`, value: it.id });
      }
    }
    select.value = current;
    select.onchange = () => commit(select.value);
    el = select;
  } else {
    const type = field.dataType === "DATE" ? "date" : field.dataType === "NUMBER" ? "number" : "text";
    const input = parent.createEl("input", { type, cls: "ghp-control" });
    if (type === "number") input.step = "any";
    input.value = current;
    let last = current;
    const fire = () => {
      // A number box reports "" for text it can't read ("-", "1e"); that is not a request to clear the field.
      if (input.validity.badInput) return;
      if (input.value !== last) {
        last = input.value;
        commit(input.value);
      }
    };
    // Dates commit as soon as one is picked; text and numbers on Enter or when leaving the box.
    if (type === "date") input.onchange = fire;
    else input.onblur = fire;
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        fire();
        input.blur();
      }
    };
    if (cancel) {
      input.addEventListener("keydown", (e) => {
        // Removing a focused box fires blur in Chromium, which would save what Escape meant to drop.
        if (e.key === "Escape") last = input.value;
      });
    }
    el = input;
  }

  el.addEventListener("keydown", (e: Event) => {
    if ((e as KeyboardEvent).key === "Escape" && cancel) {
      e.preventDefault();
      cancel();
    }
  });
  return el;
}
