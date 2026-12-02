# GitHub Projects for Obsidian

View and edit your [GitHub Projects](https://docs.github.com/issues/planning-and-tracking-with-projects) boards, tables and roadmaps without leaving Obsidian.

> Status: early development. Viewing and editing work; notes sync and Roadmap layout are next.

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

### Roadmap

1. Read-only Board and Table views ✓
2. Editing: drag cards between columns, inline field edits, new draft items, archive ✓
3. Items as notes ← *in progress* (frontmatter sync for Dataview and Bases), Roadmap layout, embeddable boards in notes
4. Polish and community plugin release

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

## Development

```bash
npm install
npm run dev     # rebuilds main.js on change
npm test        # unit tests
npm run build   # type check and production build
```

Symlink or copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/github-projects/` to try it.

## License

MIT
