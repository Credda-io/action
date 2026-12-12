import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { canaryProblems } from './canary.mjs';
import { reachRecord } from '../findings.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/security-reach/${name}.json`, import.meta.url), 'utf8'));
const input = (expect, name, over = {}) => {
  const report = fixture(name);
  return { expect, report, count: String(report.findings.length), reach: reachRecord(report), ...over };
};

test('the known flaw passes as proven and the fixed version as clean', () => {
  assert.deepEqual(canaryProblems(input('proven', 'flat-vulnerable')), []);
  assert.deepEqual(canaryProblems(input('clean', 'flat-clean')), []);
});

test('an engine that proves nothing fails on the known flaw', () => {
  assert.match(canaryProblems(input('proven', 'flat-clean')).join(), /not proven/);
});

test('a finding of another class is not the known flaw', () => {
  const i = input('proven', 'flat-vulnerable');
  i.report.findings = [{ ...i.report.findings[0], class: 'PATH_TRAVERSAL' }];
  assert.match(canaryProblems({ ...i, count: '1' }).join(), /not proven/);
});

test('a finding on the fixed version fails', () => {
  assert.match(canaryProblems(input('clean', 'flat-vulnerable')).join(), /reported as proven/);
});

test('clean without proof that the code ran fails', () => {
  assert.match(canaryProblems(input('clean', 'flat-clean', { reach: null })).join(), /nothing shows/);
  assert.match(canaryProblems(input('clean', 'flat-clean', { reach: { limited: true, functions: 4 } })).join(), /not really tested/);
  assert.match(canaryProblems(input('clean', 'flat-clean', { reach: { limited: false, functions: 0 } })).join(), /not really tested/);
});

test('a missing report, or an output that disagrees with it, fails', () => {
  assert.match(canaryProblems({ expect: 'clean', report: null, count: '0', reach: null }).join(), /security\.json is missing/);
  assert.match(canaryProblems(input('proven', 'flat-vulnerable', { count: '' })).join(), /security-findings says ''/);
});
