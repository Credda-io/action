# Changelog

Behaviour changes a workflow author needs to know about. Engine versions are
recorded in `engine.lock.json` and the release notes of each tag.

## Unreleased

### Changed: the Action's display name is Achilles

- **Before:** the Marketplace name, step names and the job summary headers
  for discovery, sweep, pull requests and integrations said Credda.
- **Now:** they say Achilles. The security summary header still says
  `## Credda security` for now.
- **What to do:** nothing. The install reference `Credda-io/action@v1`, every
  input and output name, the `credda` label, the `metering-url` and
  `engine-url` defaults and the `CREDDA_*` variables are unchanged. A workflow
  that matches on the old summary header text (for example `## Credda
  discovery`) needs the new text.

### Added: `ci-verdict`, labels for failed jobs on the job summary (off by default)

- **Before:** the action said nothing about the other jobs in a run.
- **Now:** with `ci-verdict: 'true'`, a last step reads the jobs of the same
  workflow run from GitHub's API and labels each one that finished without
  passing: `CI, not the code` or `no verdict`. Each row has an Evidence
  column: the job conclusion value (such as `cancelled` or `timed_out`), or the
  failing step's name with the ci-verdict rule and the pattern that matched.
  When no rule matched, the label is `no verdict`. A failing step whose name
  also names tests is never labelled CI by its name. The decisions are ci-verdict's own
  code, vendored unchanged. It writes to the job summary only, downloads no
  log, reruns nothing, never comments and never changes the job result. No
  label is proven. ci-verdict's precision has not been measured on labelled
  real runs, and the summary says so.
- **What to do:** nothing, unless you want it. To turn it on, set
  `ci-verdict: 'true'`, add `actions: read` to your workflow's `permissions:`
  block, and put the job after the jobs you want labelled. Without a
  `permissions:` block, whether the token can read the jobs depends on your
  repository's or organization's default token permissions. See
  "Labelling failed jobs" in README.md.

This takes effect for `@v1` users only when the `v1` tag is moved to a commit that
carries it.

### Added: `pr-comment`, one proven comment on a pull request (off by default)

- **Before:** security mode posted nothing. Findings went to the job summary
  and to code scanning.
- **Now:** with `pr-comment: 'true'` on a `pull_request` event, security mode
  keeps one comment on the pull request, found by the hidden line
  `<!-- credda:security -->` and edited in place on each run. It lists only
  proven findings, each with a fingerprint from its class, package, file and
  function (not its line), the probe's sentence and a link to the run. A run
  that proves nothing posts nothing, unless an earlier comment exists: then it
  is edited to say the earlier findings no longer prove. Nothing is attempted
  on a pull request from a fork, and the log says why. A refused post is a
  warning and never changes the job result.
- **What to do:** nothing, unless you want it. To turn it on, set
  `pr-comment: 'true'` and add `pull-requests: write` to your workflow's
  `permissions:` block. See "One comment on the pull request" in README.md.

This takes effect for `@v1` users only when the `v1` tag is moved to a commit that
carries it.

### Changed: security runs report a metering receipt

- **Before:** `mode: security` reported no receipt, so its runs were not counted
  toward seats or the monthly run allowance.
- **Now:** a security run that produced a result reports one receipt, the same
  nine fields investigate and triage send, with the outcome `SECURITY_PROVEN` or
  `SECURITY_NOTHING_PROVEN`. It fails open exactly as the other modes do: a
  metering failure or a 402 from the meter never changes the job.
- **If the receipt fails:** the run is not counted toward seats or the run
  allowance. The job log prints one line saying no receipt was reported, with
  the reason, and the run still finishes with its normal result.
- **What to do:** nothing. `metering-url: ''` still turns the request off.

This takes effect for `@v1` users only when the `v1` tag is moved to a commit that
carries it.

### Changed: the `label` default is `credda`

- **Before:** `label` defaulted to `credda,codereef`, carrying both names through
  the CodeReef to Credda rename.
- **Now:** `label` defaults to `credda`. A `codereef` label is still accepted
  wherever `credda` is, and the run log shows a deprecation warning asking you to
  rename the label. A workflow that sets `label: credda,codereef` explicitly gets
  both, with no warning. In triage mode, an issue opened carrying `codereef` is
  still treated as labelled.
- **What to do:** create the `credda` label, relabel open issues, and change any
  `if: github.event.label.name == 'codereef'` in your workflow to `credda`. See
  "If your issues use the `codereef` label" in README.md.
- **Next:** a later release drops the `codereef` alias. This file will say which.

This takes effect for `@v1` users only when the `v1` tag is moved to a commit that
carries it.
