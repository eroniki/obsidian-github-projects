import { describe, expect, it } from "vitest";
import { bareRefs, findRefs, itemKey, lineAt, linkMentions, mentionedKeys, shortLabel } from "../src/links/refs";
import { linkedNotes, MentionIndex } from "../src/links/MentionIndex";

describe("finding mentions", () => {
  it("finds issue and PR URLs and owner/repo#n shorthand, as one key", () => {
    const text = [
      "See https://github.com/Eroniki/App/issues/12 and",
      "https://github.com/eroniki/app/pull/7#issuecomment-1 plus eroniki/app#12 (dup) and other-org/lib.js#3.",
    ].join("\n");
    expect([...mentionedKeys(text)].sort()).toEqual(["eroniki/app#12", "eroniki/app#7", "other-org/lib.js#3"]);
  });

  it("doesn't read a URL's path or other links as shorthand", () => {
    expect(mentionedKeys("https://example.com/a/b#12 and https://github.com/a/b/blob/main/x#L3").size).toBe(0);
    expect(mentionedKeys("foo@a/b#1 and x/a/b#2").size).toBe(0);
  });

  it("finds shorthand at the start, after punctuation and back to back, with exact positions", () => {
    const text = "a/b#1,c/d#2 (e/f#3)\ng/h#4";
    const refs = findRefs(text);
    expect(refs.map((r) => r.key)).toEqual(["a/b#1", "c/d#2", "e/f#3", "g/h#4"]);
    for (const r of refs) expect(text.slice(r.start, r.end)).toBe(r.key);
    expect(refs.map((r) => r.text)).toEqual(refs.map((r) => r.key));
  });

  it("ignores code, wikilinks and embeds", () => {
    const text = "`a/b#1`\n```\na/b#2\nhttps://github.com/a/b/issues/3\n```\n[[a/b#4]] ![[c/d#5]]\n~~~js\na/b#6";
    expect(mentionedKeys(text).size).toBe(0);
  });

  it("closes a fence that has nothing in it", () => {
    expect([...mentionedKeys("```\n```\na/b#9")]).toEqual(["a/b#9"]);
    expect([...mentionedKeys("```inline``` a/b#8")]).toEqual(["a/b#8"]);
  });

  it("counts mentions in frontmatter properties", () => {
    expect([...mentionedKeys("---\nrelated: eroniki/app#4\n---\nbody")]).toEqual(["eroniki/app#4"]);
  });

  it("keys items the same way", () => {
    expect(itemKey("Eroniki/App", 12)).toBe("eroniki/app#12");
    expect(itemKey(undefined, 3)).toBeUndefined();
    expect(shortLabel("eroniki/app#12")).toBe("app#12");
  });
});

describe("linking mentions", () => {
  const link = (key: string) => (key === "eroniki/app#1" ? "[[Fix login bug|app#1]]" : undefined);

  it("rewrites bare mentions of items with notes and leaves the rest", () => {
    const text = "Do eroniki/app#1 then eroniki/app#2.\nhttps://github.com/eroniki/app/issues/1";
    const out = linkMentions(text, link);
    expect(out.count).toBe(2);
    expect(out.text).toBe("Do [[Fix login bug|app#1]] then eroniki/app#2.\n[[Fix login bug|app#1]]");
  });

  it("leaves frontmatter, markdown links and autolinks alone", () => {
    const text = "---\nrel: eroniki/app#1\n---\n[bug](https://github.com/eroniki/app/issues/1) <https://github.com/eroniki/app/issues/1>";
    expect(linkMentions(text, link).count).toBe(0);
    expect(bareRefs(text)).toEqual([]);
    // …but they still count as mentions for the index.
    expect(findRefs(text).length).toBe(3);
  });

  it("shows the line a mention is on", () => {
    const text = "# Notes\n- [ ] follow up on eroniki/app#1 today\nend";
    expect(lineAt(text, text.indexOf("eroniki"))).toBe("follow up on eroniki/app#1 today");
  });
});

describe("mention index", () => {
  it("tracks mentions, item notes, renames and deletes", () => {
    const idx = new MentionIndex();
    idx.set("Daily.md", new Set(["eroniki/app#1", "eroniki/app#2"]));
    idx.set("Items/Fix login bug.md", new Set(["eroniki/app#1"]), { id: "a", key: "eroniki/app#1" });
    expect(idx.mentioning("eroniki/app#1").sort()).toEqual(["Daily.md", "Items/Fix login bug.md"]);
    expect(idx.noteFor("a", undefined)).toBe("Items/Fix login bug.md");
    expect(idx.noteFor(undefined, "eroniki/app#1")).toBe("Items/Fix login bug.md");

    expect(idx.set("Daily.md", new Set(["eroniki/app#2", "eroniki/app#1"]))).toBe(false); // unchanged
    idx.rename("Daily.md", "Journal/Daily.md");
    expect(idx.mentioning("eroniki/app#2")).toEqual(["Journal/Daily.md"]);
    idx.rename("Items/Fix login bug.md", "Items/Login.md");
    expect(idx.noteFor("a", undefined)).toBe("Items/Login.md");

    idx.set("Journal/Daily.md", new Set());
    expect(idx.mentioning("eroniki/app#2")).toEqual([]);
    idx.remove("Items/Login.md");
    expect(idx.noteFor("a", "eroniki/app#1")).toBeUndefined();
  });

  it("joins text mentions with wikilinks to the item's note, without the note itself", () => {
    const idx = new MentionIndex();
    idx.set("Items/Draft idea.md", new Set(), { id: "d" });
    idx.set("Items/Fix.md", new Set(["eroniki/app#1"]), { id: "a", key: "eroniki/app#1" });
    idx.set("Meeting.md", new Set(["eroniki/app#1"]));
    const backlinks: Record<string, string[]> = {
      "Items/Fix.md": ["Meeting.md", "Plan.md", "Items/Fix.md"],
      "Items/Draft idea.md": ["Plan.md"],
    };
    const bl = (p: string) => backlinks[p] ?? [];
    expect(linkedNotes(idx, { id: "a", key: "eroniki/app#1" }, bl)).toEqual([
      { path: "Meeting.md", via: "mention" },
      { path: "Plan.md", via: "link" },
    ]);
    // Drafts have no key, so only links to their note count.
    expect(linkedNotes(idx, { id: "d" }, bl)).toEqual([{ path: "Plan.md", via: "link" }]);
    // Items without a note still get their text mentions.
    idx.set("Other.md", new Set(["eroniki/app#9"]));
    expect(linkedNotes(idx, { id: "z", key: "eroniki/app#9" }, bl)).toEqual([{ path: "Other.md", via: "mention" }]);
  });
});
