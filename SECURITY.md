# Security

## Your GitHub token

The plugin needs a GitHub personal access token to read and edit your projects.

- It is stored in your vault, in `.obsidian/plugins/github-projects/data.json`, in plain text.
  Anyone who can read that file can use the token. Don't commit it to a public repository or sync it
  to a shared folder.
- It is only ever sent to `api.github.com`, over HTTPS, in the `Authorization` header.
- Give it the smallest access that works. A fine-grained token limited to the repositories and
  organization projects you use is better than a classic token with `repo`.
- If you think it leaked, revoke it at <https://github.com/settings/tokens> and create a new one.

## Reporting a vulnerability

Please don't open a public issue. Use GitHub's private reporting:
<https://github.com/eroniki/obsidian-github-projects/security/advisories/new>.
You'll get a reply within a week.
