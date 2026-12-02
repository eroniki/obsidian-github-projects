/**
 * Finding references to GitHub issues and pull requests in note text.
 *
 * Two forms count as a mention of an item:
 *   - a URL like https://github.com/owner/repo/issues/12 or …/pull/12
 *   - shorthand like owner/repo#12
 * Both become the same key, "owner/repo#12" (lowercase), which is also how project items are keyed.
 * Code blocks, inline code and wikilinks are ignored ("[[a/b#12]]" is a heading link, not an issue).
 */

export interface Ref {
  /** "owner/repo#12", lowercase. */
  key: string;
  kind: "url" | "short";
  /** Position of the matched text in the original string. */
  start: number;
  end: number;
  text: string;
}

export function itemKey(repository: string | undefined, number: number | undefined): string | undefined {
  return repository && number ? `${repository}#${number}`.toLowerCase() : undefined;
}

/** "eroniki/app#12" → "app#12": short enough for a link label or a card. */
export function shortLabel(key: string): string {
  const [repo, n] = key.split("#");
  return `${repo.split("/")[1] ?? repo}#${n}`;
}

const URL_RE = /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(?:issues|pull)\/(\d+)(?:[/?#][^\s)\]>"']*)?/g;
// Owner names have no dots, so "x.com/a#1" and the tail of a URL can't match; the leading group
// keeps it from starting in the middle of a word or path. (No lookbehind: iOS before 16.4 can't
// parse one, and the plugin wouldn't load there at all.)
const SHORT_RE = /(^|[^\w./@#-])([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)#(\d+)(?![\w-])/g;

/** Replace the parts of the text that can't hold a mention with spaces, keeping positions. */
export function mask(text: string, opts: { links?: boolean; frontmatter?: boolean } = {}): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  let out = text;
  if (opts.frontmatter) out = out.replace(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, blank);
  out = maskFences(out)
    .replace(/(`+)[^`\n]*?\1/g, blank) // inline code
    .replace(/!?\[\[[^\]\n]*\]\]/g, blank); // wikilinks and embeds
  if (opts.links) {
    out = out
      .replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, blank) // markdown links: rewriting inside would break them
      .replace(/<https?:\/\/[^>\s]*>/g, blank); // autolinks
  }
  return out;
}

/** Blank fenced code blocks line by line (an unclosed fence runs to the end, as in Obsidian). */
function maskFences(text: string): string {
  const lines = text.split("\n");
  let fence: RegExp | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      if (fence.test(line)) fence = undefined;
    } else {
      const open = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      // A backtick fence's info string can't hold backticks: "```code```" on one line is inline code.
      if (!open || (open[1][0] === "`" && line.slice(open.index + open[0].length).includes("`"))) continue;
      fence = new RegExp(`^[ \\t]*${open[1][0] === "`" ? "`" : "~"}{${open[1].length},}[ \\t]*$`);
    }
    lines[i] = line.replace(/[^\r]/g, " ");
  }
  return lines.join("\n");
}

function scan(masked: string, original: string): Ref[] {
  const refs: Ref[] = [];
  for (const m of masked.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    refs.push({ key: `${m[1]}/${m[2]}#${m[3]}`.toLowerCase(), kind: "url", start, end: start + m[0].length, text: original.slice(start, start + m[0].length) });
  }
  // URLs are matched first; blank them so their path isn't read as shorthand too.
  let rest = masked;
  for (const r of refs) rest = rest.slice(0, r.start) + " ".repeat(r.end - r.start) + rest.slice(r.end);
  for (const m of rest.matchAll(SHORT_RE)) {
    const start = (m.index ?? 0) + m[1].length;
    const end = (m.index ?? 0) + m[0].length;
    refs.push({ key: `${m[2]}/${m[3]}#${m[4]}`.toLowerCase(), kind: "short", start, end, text: original.slice(start, end) });
  }
  return refs.sort((a, b) => a.start - b.start);
}

/** Every mention in a note, frontmatter properties included (`related: eroniki/app#3` counts). */
export function findRefs(text: string): Ref[] {
  return scan(mask(text), text);
}

/** The distinct item keys a note mentions. */
export function mentionedKeys(text: string): Set<string> {
  // Cheap check first: most notes mention nothing.
  if (!text.includes("#") && !text.includes("github.com")) return new Set();
  return new Set(findRefs(text).map((r) => r.key));
}

/** Mentions that can be turned into links: not in frontmatter, code, markdown links or wikilinks. */
export function bareRefs(text: string): Ref[] {
  return scan(mask(text, { links: true, frontmatter: true }), text);
}

/**
 * Turn bare mentions into wikilinks, for items that have a note. Mentions inside frontmatter,
 * code, markdown links and existing wikilinks are left alone.
 * `linkFor(key, ref)` returns the full replacement (e.g. "[[Fix login|app#12]]") or undefined to skip.
 */
export function linkMentions(text: string, linkFor: (key: string, ref: Ref) => string | undefined): { text: string; count: number } {
  const refs = bareRefs(text);
  let out = "";
  let last = 0;
  let count = 0;
  for (const r of refs) {
    const link = linkFor(r.key, r);
    if (!link) continue;
    out += text.slice(last, r.start) + link;
    last = r.end;
    count++;
  }
  return { text: out + text.slice(last), count };
}

/** The line around a position, trimmed, for showing a mention in context. */
export function lineAt(text: string, pos: number, max = 160): string {
  const start = text.lastIndexOf("\n", pos - 1) + 1;
  let end = text.indexOf("\n", pos);
  if (end < 0) end = text.length;
  let line = text.slice(start, end).trim().replace(/^([-*+]|\d+\.)\s+(\[.\]\s+)?/, "");
  if (line.length > max) line = line.slice(0, max - 1) + "…";
  return line;
}
