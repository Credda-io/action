# Changelog

Behaviour changes a workflow author needs to know about. Engine releases and
their numbers are recorded in `SYNC.md` and the release notes of each tag.

## Unreleased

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
