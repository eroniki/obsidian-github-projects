# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Set up

```bash
npm ci
npm run dev     # rebuilds main.js on change
```

Link the repository folder into a test vault as `<vault>/.obsidian/plugins/github-projects/`
(or copy `main.js`, `manifest.json` and `styles.css` there) and reload Obsidian. Use a test vault
and a throwaway GitHub project: the plugin writes to both.

Never put real tokens, repository or project names, item titles or people in tests, fixtures, screenshots or
issues. Tests use made-up repositories (`eroniki/app`, `o/r`), project ids (`PVT_1`) and notes (`Items/Login.md`).

## Before you open a pull request

```bash
npm run lint    # ESLint with eslint-plugin-obsidianmd, the rules Obsidian's review bot uses
npm test        # unit tests (vitest)
npm run build   # type check and production build
```

CI runs the same three. Please:

- keep pull requests to one change, with tests for new behaviour in `tests/`;
- add a line to `CHANGELOG.md` under **Unreleased**;
- update the README when a setting, command or note format changes.

[@eroniki](https://github.com/eroniki) reviews every pull request (see `.github/CODEOWNERS`).

## Code layout

| Folder | What's there |
| --- | --- |
| `src/github/` | GraphQL queries, the client, and `normalize.ts`, which turns responses (`raw.ts`) into `src/model.ts` |
| `src/views/` | Filtering, sorting and grouping a saved view |
| `src/edit/` | Optimistic edits that roll back when GitHub refuses them |
| `src/sync/` | Items as notes: frontmatter model, two-way sync, field tags |
| `src/links/` | Backlinks: mention parsing, the link index and the GitHub links pane |
| `src/graph/` | Dependency graph view and graph color groups |
| `src/ui/` | Board and table views, controls and modals |

Logic that doesn't need Obsidian lives in plain functions so it can be tested without it.

## Versions and releases

The project follows [Semantic Versioning](https://semver.org/). See
[Releasing](README.md#releasing) for what counts as a breaking change and how a release is cut.
