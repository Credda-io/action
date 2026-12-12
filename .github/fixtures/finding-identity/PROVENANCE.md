# Where these fixtures came from

Every report here was written by `credda security`, not by hand.

- `flat.json`, `minimist.json` and `adm-zip.json`: engine v0.1.31, run by this
  action on a GitHub runner on 2026-12-12, each on a release of that package
  with a published flaw of the class it reports.
- `filed-before.json`: what this action's own code at commit `05aff7ee` made of
  those three reports and of `../security-workspace/material-ui.json`: the pull
  request comment, and the title, text and labels of each Linear and Jira issue.
  It is how a comment and an issue look that were filed before
  finding-identity.mjs. Do not regenerate it with newer code.

Changes made after the engine wrote each report, and only these: the checkout's
path was rewritten to `/home/runner/work/_temp/<name>`, each finding's `program`
(the exploit) was replaced by a note giving its length, and the top-level keys
these tests do not read were left out.
