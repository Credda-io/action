/*
 * The label rule in labels.mjs: `credda` by default, `codereef` still accepted
 * with a deprecation warning wherever `credda` is.
 *
 * Run with `node --test .github/labels.test.mjs`. Nothing is installed.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { DEFAULT_LABELS, deprecationWarning, matchLabel, parseLabels } from '../labels.mjs';

const root = new URL('..', import.meta.url);

describe('the label default', () => {
  it('is credda alone, in labels.mjs and in action.yml', () => {
    assert.deepEqual(parseLabels(DEFAULT_LABELS), ['credda']);
    const yml = readFileSync(new URL('action.yml', root), 'utf8');
    const block = /^ {2}label:\n(?: {4}.*\n|\n)*?[ ]{4}default:[ ]*(.+)$/m.exec(yml);
    assert.ok(block, 'action.yml has no label input with a default');
    assert.equal(block[1].trim(), 'credda');
  });

  it('is what run.mjs falls back to', () => {
    const run = readFileSync(new URL('run.mjs', root), 'utf8');
    assert.match(run, /env\('CREDDA_LABEL', DEFAULT_LABELS\)/);
  });
});

describe('matchLabel', () => {
  const byDefault = parseLabels(DEFAULT_LABELS);

  it('runs on credda with no warning', () => {
    assert.deepEqual(matchLabel(byDefault, 'credda'), { match: true, deprecated: false });
  });

  it('still runs on codereef by default, flagged as deprecated', () => {
    assert.deepEqual(matchLabel(byDefault, 'codereef'), { match: true, deprecated: true });
  });

  it('does not run on an unrelated label or on none', () => {
    assert.deepEqual(matchLabel(byDefault, 'bug'), { match: false, deprecated: false });
    assert.deepEqual(matchLabel(byDefault, undefined), { match: false, deprecated: false });
    assert.deepEqual(matchLabel(byDefault, ''), { match: false, deprecated: false });
  });

  it('does not nag a repository that listed codereef explicitly', () => {
    assert.deepEqual(matchLabel(parseLabels('credda,codereef'), 'codereef'), { match: true, deprecated: false });
  });

  it('does not invent codereef for a list without credda', () => {
    assert.deepEqual(matchLabel(parseLabels('security'), 'codereef'), { match: false, deprecated: false });
    assert.deepEqual(matchLabel(parseLabels('security'), 'security'), { match: true, deprecated: false });
  });

  it('keeps * as any label, including an event with no label name', () => {
    assert.deepEqual(matchLabel(['*'], 'anything'), { match: true, deprecated: false });
    assert.deepEqual(matchLabel(['*'], undefined), { match: true, deprecated: false });
  });

  it('does not treat inherited object keys as aliases', () => {
    assert.deepEqual(matchLabel(byDefault, 'constructor'), { match: false, deprecated: false });
    assert.deepEqual(matchLabel(byDefault, '__proto__'), { match: false, deprecated: false });
  });

  it('parses the input as a trimmed comma-separated list', () => {
    assert.deepEqual(parseLabels(' credda , codereef ,,'), ['credda', 'codereef']);
    assert.deepEqual(parseLabels(undefined), []);
  });
});

describe('the deprecation warning', () => {
  it('is a GitHub warning annotation that names both labels', () => {
    const line = deprecationWarning('codereef');
    assert.match(line, /^::warning /);
    assert.match(line, /'codereef'/);
    assert.match(line, /'credda'/);
  });
});
