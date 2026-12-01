# GitHub Projects for Obsidian

View and edit your [GitHub Projects](https://docs.github.com/issues/planning-and-tracking-with-projects) boards, tables and roadmaps without leaving Obsidian.

> Status: early development. Step 1 (read-only Board and Table views) is in progress.

## Features

- Open any user or organization project (Projects v2) in an Obsidian tab
- All of the project's saved views, as tabs
- **Board** layout: columns from the view's column field, swimlanes from its group-by field
- **Table** layout: the view's visible fields, grouping and sorting
- The view's saved filter is applied, plus a quick filter box using the same syntax
  (`assignee:@me`, `label:bug`, `status:"In Progress"`, `-is:closed`, `sprint:@current`, `estimate:>3`, `due:<@today+1w`, `no:assignee`, …)
- Works on desktop and mobile

### Roadmap

1. Read-only Board and Table views ← *you are here*
2. Editing: drag cards between columns, inline field edits, new draft items, archive
3. Items as notes (frontmatter sync for Dataview and Bases), Roadmap layout, embeddable boards in notes
4. Polish and community plugin release

## Setup

1. Create a GitHub token:
   - **Classic token**: scopes `project` (or `read:project` for read-only) and `repo` if your project contains private issues.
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
