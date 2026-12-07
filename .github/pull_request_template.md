## What changed

## Why

Jira: EN-

## How it was tested

<!-- The exact commands you ran and what they printed. Say what you did not run, and why. -->

## Risk and rollback

<!-- What could break, who would notice, and how to undo it. -->

## Checklist

- [ ] No secrets: `gitleaks git . --no-banner --redact` is clean.
- [ ] Every number follows credda-honest-figures: read off a committed artifact, with its denominator and date.
- [ ] No `.github/` changes, unless this pull request intends them and says so.

## Repo checks (action)

- [ ] No release-critical string gained a literal copy: the audience, the endpoint and the version are still read from the launcher and the lockfile.
- [ ] The digest is still verified against the committed `engine.lock.json` before anything executes.
- [ ] The permission set a default install needs is unchanged, or this pull request changes `action.yml` and `web/tools/check-install.mjs` together and says why.
- [ ] Nothing here merges anything.
