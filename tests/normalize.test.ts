import { describe, expect, it } from "vitest";
import { normalizeField, normalizeFieldValue, normalizeItem, normalizeView } from "../src/github/normalize";

describe("normalize", () => {
  it("treats an item type it doesn't know as redacted", () => {
    expect(normalizeItem({ id: "PVTI_1", type: "SOMETHING_NEW" }).type).toBe("REDACTED");
    expect(normalizeItem({ id: "PVTI_2", type: null }).type).toBe("REDACTED");
    expect(normalizeItem({ id: "PVTI_3", type: "DRAFT_ISSUE", content: { title: "Draft" } })).toMatchObject({
      type: "DRAFT_ISSUE",
      title: "Draft",
      assignees: [],
      labels: [],
      archived: false,
    });
  });

  it("shows items the token can't see as no access", () => {
    expect(normalizeItem({ id: "PVTI_4", type: "REDACTED", content: null }).title).toBe("(no access)");
  });

  it("skips null nodes and fields without an id", () => {
    expect(normalizeField(null)).toBeNull();
    expect(normalizeField({ name: "No id" })).toBeNull();
    const view = normalizeView({
      id: "V1",
      number: 1,
      name: "Board",
      layout: "BOARD_LAYOUT",
      verticalGroupByFields: { nodes: [null, { id: "F1" }, {}] },
      sortByFields: { nodes: [{ direction: "DESC", field: { id: "F2" } }, { direction: "ASC", field: null }] },
    });
    expect(view).toMatchObject({ layout: "board", filter: "", verticalGroupBy: ["F1"], sortBy: [{ fieldId: "F2", direction: "DESC" }] });
  });

  it("drops field values it can't place", () => {
    expect(normalizeFieldValue({ __typename: "ProjectV2ItemFieldTextValue" })).toBeNull();
    expect(normalizeFieldValue({ __typename: "ProjectV2ItemFieldNumberValue", number: null, field: { id: "F" } })).toBeNull();
    expect(normalizeFieldValue({ __typename: "ProjectV2ItemFieldDateValue", date: "2026-12-05T00:00:00Z", field: { id: "F" } })).toEqual([
      "F",
      { kind: "date", date: "2026-12-05" },
    ]);
  });
});
