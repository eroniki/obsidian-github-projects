import type { Item, Project } from "../src/model";

export const STATUS = "F_STATUS";
export const ITER = "F_ITER";
export const EST = "F_EST";
export const DUE = "F_DUE";

function item(p: Partial<Item> & { id: string; title: string }): Item {
  return { type: "ISSUE", state: "OPEN", repository: "eroniki/app", assignees: [], labels: [], archived: false, values: {}, ...p };
}

export function makeProject(): Project {
  return {
    id: "P1",
    title: "Roadmap",
    url: "https://github.com/users/eroniki/projects/1",
    fields: [
      { id: "F_TITLE", name: "Title", dataType: "TITLE" },
      { id: "F_ASSIGNEES", name: "Assignees", dataType: "ASSIGNEES" },
      { id: "F_LABELS", name: "Labels", dataType: "LABELS" },
      {
        id: STATUS,
        name: "Status",
        dataType: "SINGLE_SELECT",
        options: [
          { id: "todo", name: "Todo", color: "GRAY" },
          { id: "doing", name: "In Progress", color: "YELLOW" },
          { id: "done", name: "Done", color: "GREEN" },
        ],
      },
      {
        id: ITER,
        name: "Sprint",
        dataType: "ITERATION",
        iterations: [
          { id: "i1", title: "Sprint 1", startDate: "2026-11-16", duration: 14, completed: true },
          { id: "i2", title: "Sprint 2", startDate: "2026-11-30", duration: 14, completed: false },
          { id: "i3", title: "Sprint 3", startDate: "2026-12-14", duration: 14, completed: false },
        ],
      },
      { id: EST, name: "Estimate", dataType: "NUMBER" },
      { id: DUE, name: "Due date", dataType: "DATE" },
    ],
    views: [],
    items: [
      item({
        id: "a",
        title: "Fix login bug",
        number: 1,
        assignees: ["eroniki"],
        labels: ["bug"],
        values: {
          [STATUS]: { kind: "singleSelect", optionId: "doing", name: "In Progress" },
          [ITER]: { kind: "iteration", iterationId: "i2", title: "Sprint 2", startDate: "2026-11-30", duration: 14 },
          [EST]: { kind: "number", number: 3 },
          [DUE]: { kind: "date", date: "2026-12-05" },
        },
      }),
      item({
        id: "b",
        title: "Write docs",
        number: 2,
        labels: ["docs"],
        values: {
          [STATUS]: { kind: "singleSelect", optionId: "todo", name: "Todo" },
          [ITER]: { kind: "iteration", iterationId: "i3", title: "Sprint 3", startDate: "2026-12-14", duration: 14 },
          [EST]: { kind: "number", number: 1 },
        },
      }),
      item({
        id: "c",
        title: "Ship v1",
        type: "PULL_REQUEST",
        state: "MERGED",
        number: 3,
        assignees: ["alice"],
        values: {
          [STATUS]: { kind: "singleSelect", optionId: "done", name: "Done" },
          [ITER]: { kind: "iteration", iterationId: "i1", title: "Sprint 1", startDate: "2026-11-16", duration: 14 },
          [EST]: { kind: "number", number: 8 },
          [DUE]: { kind: "date", date: "2026-11-20" },
        },
      }),
      item({ id: "d", title: "Idea: dark mode", type: "DRAFT_ISSUE", state: undefined, repository: undefined }),
      item({ id: "e", title: "Old thing", archived: true, values: {} }),
    ],
  };
}
