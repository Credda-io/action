/*
 * Which issue labels this action acts on.
 *
 * Kept apart from run.mjs, which does its work at import time, so the rule can
 * be tested on its own (`node --test .github/labels.test.mjs`).
 *
 * THE RENAME. This action shipped as CodeReef with a default label of
 * `codereef`, and until 2026-12 the default was `credda,codereef` so that a
 * repository whose issues already carried `codereef` kept working. The default
 * is now `credda` alone. A `codereef` label is still ACCEPTED wherever `credda`
 * is, with a deprecation warning, because the failure it guards against is
 * silent: the workflow runs, the action starts, and it skips every issue
 * because the label no longer matches. Nothing errors, so nobody finds out.
 *
 * Drop LEGACY_LABEL_ALIASES in a later release, and say so in CHANGELOG.md.
 */

/** The default label list, as action.yml and run.mjs both spell it. */
export const DEFAULT_LABELS = 'credda';

/** Old label name -> the current name it stands in for. */
export const LEGACY_LABEL_ALIASES = Object.freeze({ codereef: 'credda' });

/** Parse the comma-separated `label` input. '*' means any label. */
export function parseLabels(raw) {
  return String(raw ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/**
 * Whether `name` triggers this action, and whether it did so only through a
 * legacy alias.
 *
 * - `*` in the list accepts anything, never as deprecated.
 * - A name in the list matches, never as deprecated. A repository that writes
 *   `label: credda,codereef` explicitly has asked for both and is not nagged.
 * - Otherwise a legacy name matches when its current name is in the list, and
 *   the match is reported as deprecated so the caller can warn.
 */
export function matchLabel(expected, name) {
  // '*' first, as run.mjs always checked it: any label passes, including an
  // event that carries no label name at all.
  if (expected.includes('*')) return { match: true, deprecated: false };
  if (typeof name !== 'string' || name === '') return { match: false, deprecated: false };
  if (expected.includes(name)) return { match: true, deprecated: false };
  const current = Object.hasOwn(LEGACY_LABEL_ALIASES, name) ? LEGACY_LABEL_ALIASES[name] : undefined;
  if (current !== undefined && expected.includes(current)) return { match: true, deprecated: true };
  return { match: false, deprecated: false };
}

/** The `::warning::` line for a label matched only through its legacy alias. */
export function deprecationWarning(name) {
  const current = LEGACY_LABEL_ALIASES[name];
  return (
    `::warning title=Deprecated label::The '${name}' label is deprecated. ` +
    `Credda still runs on it for now, but a later release will not. ` +
    `Rename the label to '${current}' in this repository (and in your workflow's if:, if it names '${name}').`
  );
}
