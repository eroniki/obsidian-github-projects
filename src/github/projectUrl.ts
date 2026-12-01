export interface ProjectRef {
  ownerType: "user" | "organization";
  owner: string;
  number: number;
  /** Optional saved view number from a /views/N URL. */
  view?: number;
}

const URL_RE =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/(users|orgs)\/([A-Za-z0-9-_.]+)\/projects\/(\d+)(?:\/views\/(\d+))?\/?(?:[?#].*)?$/i;

/** Parse a GitHub project URL such as https://github.com/users/eroniki/projects/3/views/2 */
export function parseProjectUrl(input: string): ProjectRef | null {
  const m = URL_RE.exec(input.trim());
  if (!m) return null;
  return {
    ownerType: m[1].toLowerCase() === "orgs" ? "organization" : "user",
    owner: m[2],
    number: Number(m[3]),
    view: m[4] ? Number(m[4]) : undefined,
  };
}

export function projectUrl(ref: ProjectRef): string {
  const seg = ref.ownerType === "organization" ? "orgs" : "users";
  return `https://github.com/${seg}/${ref.owner}/projects/${ref.number}`;
}
