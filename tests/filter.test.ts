import { describe, expect, it } from "vitest";
import { compileFilter, resolveDate, tokenize } from "../src/views/filter";
import { localIsoDate } from "../src/views/values";
import { makeProject } from "./fixtures";

const project = makeProject();
const ctx = { fields: project.fields, viewer: "eroniki", today: "2026-12-01" };
const ids = (filter: string) => project.items.filter(compileFilter(filter, ctx).test).map((i) => i.id);

describe("filter", () => {
  it("tokenizes quotes", () => {
    expect(tokenize('status:"In Progress" label:bug')).toEqual(["status:In Progress", "label:bug"]);
  });
  it("hides archived items unless asked", () => {
    expect(ids("")).toEqual(["a", "b", "c", "d"]);
    expect(ids("is:archived")).toEqual(["e"]);
  });
  it("matches single select, OR lists and negation", () => {
    expect(ids('status:"In Progress"')).toEqual(["a"]);
    expect(ids("status:todo,done")).toEqual(["b", "c"]);
    expect(ids("-status:done")).toEqual(["a", "b", "d"]); // items without a status are kept, as on GitHub
  });
  it("handles assignee @me, labels, wildcards and is:", () => {
    expect(ids("assignee:@me")).toEqual(["a"]);
    expect(ids("label:do*")).toEqual(["b"]);
    expect(ids("is:pr")).toEqual(["c"]);
    expect(ids("is:open")).toEqual(["a", "b", "d"]);
    expect(ids("is:draft")).toEqual(["d"]);
  });
  it("handles no: and has:", () => {
    expect(ids("no:status")).toEqual(["d"]);
    expect(ids("has:due-date")).toEqual(["a", "c"]);
  });
  it("compares numbers and dates", () => {
    expect(ids("estimate:>2")).toEqual(["a", "c"]);
    expect(ids("estimate:1..3")).toEqual(["a", "b"]);
    expect(ids("due-date:>=@today")).toEqual(["a"]);
    expect(ids("due-date:<@today-7d")).toEqual(["c"]);
  });
  it("resolves iteration tokens", () => {
    expect(ids("sprint:@current")).toEqual(["a"]);
    expect(ids("sprint:@next")).toEqual(["b"]);
    expect(ids("sprint:@previous")).toEqual(["c"]);
    expect(ids("sprint:>=@current")).toEqual(["a", "b"]);
    expect(ids('sprint:"Sprint 3"')).toEqual(["b"]);
  });
  it("does free text search and reports unknown qualifiers", () => {
    expect(ids("docs")).toEqual(["b"]);
    const f = compileFilter("updated:>@today-1w status:todo", ctx);
    expect(f.unsupported).toEqual(["updated:>@today-1w"]);
    expect(project.items.filter(f.test).map((i) => i.id)).toEqual(["b"]);
  });
  it("accepts GitHub's singular names in no: and has:", () => {
    expect(ids("no:assignee")).toEqual(["b", "d"]);
    expect(ids("has:label")).toEqual(["a", "b"]);
    expect(ids("-no:assignee")).toEqual(["a", "c"]);
    expect(compileFilter("no:assignee has:label", ctx).unsupported).toEqual([]);
  });
  it("reports unknown is: values instead of matching everything or nothing", () => {
    expect(compileFilter("is:blocked", ctx).unsupported).toEqual(["is:blocked"]);
    expect(ids("-is:blocked")).toEqual(["a", "b", "c", "d"]);
  });
  it("treats apostrophes as text and skips half-typed terms", () => {
    expect(tokenize("don't panic")).toEqual(["don't", "panic"]);
    const f = compileFilter("status:", ctx);
    expect(f.unsupported).toEqual([]);
    expect(project.items.filter(f.test).map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("resolves relative dates", () => {
    expect(resolveDate("@today+1m", "2026-12-01")).toBe("2027-01-01");
    expect(resolveDate("@today-2w", "2026-12-01")).toBe("2026-11-17");
  });
  it("takes today from the local calendar, not UTC", () => {
    // 23:30 local time on Dec 1 is still Dec 1 for the user, whatever the UTC date is.
    expect(localIsoDate(new Date(2026, 11, 1, 23, 30))).toBe("2026-12-01");
    expect(localIsoDate(new Date(2026, 0, 5, 0, 15))).toBe("2026-01-05");
  });
});
