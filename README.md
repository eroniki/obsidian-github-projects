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
- Works on desktop and mobile

### Roadmap

1. Read-only Board and Table views ✓
2. Editing: drag cards between columns, inline field edits, new draft items, archive ← *you are here*
3. Items as notes (frontmatter sync for Dataview and Bases), Roadmap layout, embeddable boards in notes
4. Polish and community plugin release

## Setup

1. Create a GitHub token:
   - **Classic token**: scope `project` (`read:project` is enough if you only want to look) and `repo` if your project contains private issues.
   - **Fine-grained token**: account or organization permission *Projects: Read and write*, plus *Issues* and *Pull requests: Read* on the relevant repositories.
2. In Obsidian, open **Settings → GitHub Projects**, paste the token, and add one or more project URLs
   such as `https://github.com/users/you/projects/1` or `https://github.com/orgs/acme/projects/5`.
3. Run the **GitHub Projects: Open project** command or click the ribbon icon.

The token is stored in the vault's `.obsidian/plugins/github-projects/data.json`. Don't sync that file anywhere public.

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
