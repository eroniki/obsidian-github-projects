# GitHub Projects for Obsidian

View and edit your [GitHub Projects](https://docs.github.com/issues/planning-and-tracking-with-projects) boards and tables without leaving Obsidian,
keep one note per item, and see how items link to your notes and to each other.

> Status: beta (0.x). Board, table, editing, items as notes, backlinks and graphs work. Roadmap layout isn't built yet:
> roadmap views open as a table.

## Before you install

- **Needs a GitHub account and a personal access token.** The plugin works with projects on github.com
  (GitHub Enterprise Server isn't supported yet).
- **Network use.** The plugin talks to the GitHub API (`api.github.com`) to load and change your projects,
  and only when you open, refresh or edit a project or sync its notes. Nothing is sent anywhere else, and
  there is no telemetry.
- **Your token is stored in plain text** in `.obsidian/plugins/github-projects/data.json`. See [SECURITY.md](SECURITY.md).
- **It writes to your vault** only where you ask: item notes in the folder you choose for a project, and
  Obsidian's graph color groups when you run the color command, and board canvases in the folder you choose
  when you open a view as canvas.

## Install

From Obsidian: **Settings → Community plugins → Browse**, search for *GitHub Projects*, install and enable it.

By hand: download `main.js`, `manifest.json` and `styles.css` from the
[latest release](https://github.com/eroniki/obsidian-github-projects/releases/latest) into
`<vault>/.obsidian/plugins/github-projects/`, then enable the plugin.

## Features

- Open any user or organization project (Projects v2) in an Obsidian tab
- All of the project's saved views, as tabs
- **Board** layout: columns from the view's column field, swimlanes from its group-by field
- **Table** layout: the view's visible fields, grouping and sorting
- The view's saved filter is applied, plus a quick filter box using the same syntax
  (`assignee:@me`, `label:bug`, `status:"In Progress"`, `-is:closed`, `sprint:@current`, `estimate:>3`, `due:<@today+1w`, `no:assignee`, …)
- **Editing** (changes show instantly and roll back if GitHub refuses them):
  - drag cards between columns and swimlanes, or reorder them within a column
  - right-click a card (or tap its ⋯ button on mobile) to move it, open it on GitHub, or archive it
  - click a card to edit its title and every single select, iteration, date, number and text field
  - click a table cell to edit it in place
  - **+ Add item** creates a draft issue, or adds an existing issue or PR when you paste its URL
- **Items as notes** (optional, per project): one note per item with its fields in frontmatter, ready for Dataview and Bases.
  Editing `title` or a project field in a note sends the change to GitHub; everything else is refreshed from GitHub.
- **Backlinks for items**: notes that mention an item show up on its card, in its edit dialog and in the
  **GitHub links** pane, whether they use a GitHub URL, `owner/repo#12`, or a `[[link]]` to the item's note
- Works on desktop and mobile

### Plans

- Roadmap layout
- Boards embedded in notes
- GitHub Enterprise Server

## Setup

1. Create a GitHub token:
   - **Classic token**: scope `project` (`read:project` is enough if you only want to look) and `repo` if your project contains private issues.
   - **Fine-grained token**: account or organization permission *Projects: Read and write*, plus *Issues* and *Pull requests: Read* on the relevant repositories.
2. In Obsidian, open **Settings → GitHub Projects**, paste the token, and add one or more project URLs
   such as `https://github.com/users/you/projects/1` or `https://github.com/orgs/acme/projects/5`.
3. Run the **GitHub Projects: Open project** command or click the ribbon icon.

The token is stored in the vault's `.obsidian/plugins/github-projects/data.json`. Don't sync that file anywhere public.

## Items as notes

In **Settings → GitHub Projects**, type a folder next to a project (for example `GitHub/Roadmap`).
The plugin then keeps one note per item in that folder:

```yaml
---
title: Fix login bug
type: issue          # issue, pull_request or draft
state: open
repo: eroniki/app
number: 12
github_url: https://github.com/eroniki/app/issues/12
assignees: [eroniki]
labels: [bug]
milestone: null
status: In Progress  # one key per project field: single select, iteration, text, number, date
sprint: Sprint 2
estimate: 3
due_date: 2026-12-05
archived: false
ghp_id: PVTI_...     # links the note to the item; don't change it
ghp_project: https://github.com/users/eroniki/projects/1
---
```

- Notes sync whenever a board is opened, refreshed or edited, and with the **Sync project notes** command.
- Change `title`, `status`, `sprint`, `estimate`, … in a note and the change is sent to GitHub a moment later.
  Option names and iteration titles are matched case-insensitively; anything that doesn't match is reported and put back.
- Other keys (state, labels, assignees, …) come from GitHub and are overwritten on sync. Your own keys and the
  note body are never touched, and notes are never renamed or deleted. If an item leaves the project, its note gets `archived: true`.
- Field names become keys in lowercase with underscores (`Due date` → `due_date`).

Example Dataview query:

```dataview
TABLE status, sprint, assignees FROM "GitHub/Roadmap" WHERE !archived AND status != "Done" SORT sprint
```

## Graphs

Board fields can shape Obsidian's graph view, and the plugin has a dependency graph of its own.

**Field tags.** Synced item notes get a tag for each field value: `#gh/status/in-progress`, `#gh/sprint/sprint-12`,
`#gh/assignee/eroniki`, `#gh/label/bug`, `#gh/milestone/v1`, `#gh/type/issue`, `#gh/state/open`. Turn on *Tags*
in the graph view's filters and every value becomes a hub its items cluster around. Tags under the prefix belong
to the plugin and follow GitHub; your other tags are kept. Change or clear the prefix under **Settings → Field tags**
(changing it leaves the old tags in place).

**Graph colors.** The command *Color the graph view by a project field* adds graph color groups for one field,
using the colors the options have on GitHub (Done green, Blocked red, …). Iterations, people and labels get a
palette. It replaces only groups it made before; reopen the graph if it was open.

**Structure links.** Item notes link to related items' notes, so the graph shows epics as clusters and
dependency chains as paths:

```yaml
parent: "[[GitHub/Roadmap/Epic: launch|Epic: launch]]"
sub_issues: []
blocked_by: ["[[GitHub/Roadmap/Write docs|Write docs]]"]
blocking: []
pull_requests: ["eroniki/app#31"]  # pull requests that close this issue; a PR note has `closes` instead
```

An item with no synced note (another repo, or not on the project) is written as `owner/repo#12`. These come from
GitHub and are rewritten on sync. If GitHub doesn't return sub-issues or issue dependencies, the keys are left out.

**Dependency graph view.** The command *Open project dependency graph*, or the fork icon on a board, opens the
project as a left-to-right graph: parents before sub-issues, blockers before what they block, pull requests before
the issues they close. Color nodes by any field, choose which links to show, filter with the board's filter syntax,
and include or hide issues that aren't on the project. Open items waiting on an open blocker get a red outline.
Hover a node to highlight its neighbours; click it to open its note (or the item dialog, or GitHub with Ctrl/Cmd).
Drag to pan, scroll to zoom.

## Backlinks

Any note can point at a project item, and the item knows about it:

- **What counts as a link:** a GitHub issue or PR URL (`https://github.com/eroniki/app/issues/12`), shorthand
  (`eroniki/app#12`, also in properties like `related: eroniki/app#12`), or a `[[wikilink]]` to the item's synced note.
  Mentions inside code are ignored.
- **On the board:** cards and table rows with linked notes get a 🔗 badge with a count. Click it to open one of
  the notes (or the item's own note). The item dialog lists them under **Linked notes**, with hover previews.
- **GitHub links pane** (command *Show GitHub links for the current note*): follows the note you're in.
  On an item's note it lists every note that mentions the item, with the line that mentions it, including the
  URL and shorthand mentions that Obsidian's Backlinks pane doesn't see. On any other note it lists the items
  mentioned there with their state and status, with buttons to open them on GitHub or on the board.
- **Make them real links:** the command *Link GitHub mentions in this note to item notes* turns bare URLs and
  shorthand in the current note into `[[Item note|app#12]]` links, so Obsidian's own Backlinks pane and graph view
  show them too. It only touches the note you run it in, and skips frontmatter, code and existing links.

## Filter support

GitHub's filter language is reimplemented locally. Supported: `key:value`, comma-separated ORs, `-` negation,
quotes, `*` wildcards, `is:` (open, closed, merged, draft, issue, pr, archived), `no:` / `has:`, `assignee:` (including `@me`),
`label:`, `repo:`, `milestone:`, `title:`, any custom field by name (spaces become hyphens), number and date comparisons
(`>`, `>=`, `<`, `<=`, `a..b`), `@today±N[d|w|m|y]`, and iteration tokens `@current`, `@next`, `@previous`.
Anything else (for example `updated:`) is ignored and shown as a warning above the view.

## Board canvas

The **layout-grid** button in a project view's header, or the command **Open current view as canvas**, writes the project view to a canvas file
in your vault (folder **Board canvases**, changeable in settings) and opens it in Obsidian's own Canvas. Columns
are groups, items are cards with their key, title, labels, fields and assignees, done cards are green, and
swimlanes stack under each other. The canvas updates each time the project view refreshes. Your own notes, cards and
arrows on it are kept, and a card you moved stays where you put it until the project view changes. Delete the canvas
file to stop the updates.

The GitHub Projects, GitLab Boards and Jira Boards plugins share this canvas code, so a board looks the same
whichever service it comes from. `src/canvas/boardCanvas.ts`, `src/canvas/canvasFile.ts` and
`tests/boardCanvas.test.ts` are identical in all three repositories; change them in all three together.

## Development

```bash
npm ci
npm run dev     # rebuilds main.js on change
npm run lint    # ESLint with Obsidian's plugin rules
npm test        # unit tests
npm run build   # type check and production build
```

Symlink or copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/github-projects/` to try it.
See [CONTRIBUTING.md](CONTRIBUTING.md).

## Releasing

Versions follow [Semantic Versioning](https://semver.org/). While the version is 0.x, a breaking change bumps the
minor version; from 1.0.0 it bumps the major version. Breaking means a user has to do something after updating:

- a frontmatter key in item notes is renamed or removed, or its format changes;
- a setting is renamed or removed without migrating it;
- a command id changes (that drops the user's hotkey for it);
- `minAppVersion` goes up.

New features bump the minor version, fixes the patch version.

To release:

1. Move the **Unreleased** entries in `CHANGELOG.md` under a new version heading with today's date, and commit
   (`npm version` refuses to run with uncommitted changes).
2. `npm version patch` (or `minor` / `major`). This updates `package.json`, `manifest.json` and `versions.json`,
   commits, and tags the commit with the bare version (`0.1.1`, no `v`), which is what Obsidian expects.
3. `git push --follow-tags`. The release workflow checks the versions match, runs lint, tests and build, and opens a
   draft GitHub release with `main.js`, `manifest.json` and `styles.css` attached.
4. Read the draft and publish it. Obsidian picks up the new version from the release.

## License

MIT
