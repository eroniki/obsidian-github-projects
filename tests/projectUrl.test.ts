import { describe, expect, it } from "vitest";
import { parseProjectUrl } from "../src/github/projectUrl";

describe("parseProjectUrl", () => {
  it("parses user and org projects with optional views", () => {
    expect(parseProjectUrl("https://github.com/users/eroniki/projects/3")).toEqual({
      ownerType: "user",
      owner: "eroniki",
      number: 3,
      view: undefined,
    });
    expect(parseProjectUrl("github.com/orgs/acme-co/projects/12/views/4?query=x")).toEqual({
      ownerType: "organization",
      owner: "acme-co",
      number: 12,
      view: 4,
    });
  });
  it("rejects other URLs", () => {
    expect(parseProjectUrl("https://github.com/eroniki/repo/projects/1")).toBeNull();
    expect(parseProjectUrl("nonsense")).toBeNull();
  });
});
