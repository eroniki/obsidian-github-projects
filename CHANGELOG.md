# Changelog

All notable changes to this plugin are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/) as described in [Releasing](README.md#releasing).

## [Unreleased]

## [0.1.0] - YYYY-MM-DD

First public release.

### Added

- Open any user or organization project (Projects v2) in a tab, with each saved view as a tab.
- Board layout with columns and swimlanes, and Table layout with the view's fields, grouping and sorting.
- The view's saved filter, plus a quick filter box with the same syntax.
- Editing: drag cards between columns and swimlanes or reorder them, edit titles and every single select,
  iteration, date, number and text field, add draft issues or existing issues and pull requests, archive items.
  Changes show at once and roll back if GitHub refuses them.
- Items as notes: one note per item with its fields in frontmatter. Editing `title` or a project field in a note
  sends the change to GitHub.
- Field tags (`#gh/status/in-progress` …), structure links (`parent`, `sub_issues`, `blocked_by`, `blocking`,
  `pull_requests`) and a command that colors Obsidian's graph by a project field.
- A dependency graph view for a project.
- Backlinks: notes that mention an item by URL, `owner/repo#12` or a link to its note show on its card, in its
  dialog and in the GitHub links pane, and a command turns bare mentions into links.

[Unreleased]: https://github.com/eroniki/obsidian-github-projects/compare/0.1.0...HEAD
[0.1.0]: https://github.com/eroniki/obsidian-github-projects/releases/tag/0.1.0
