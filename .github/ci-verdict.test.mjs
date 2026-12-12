/*
 * `ci-verdict`: labels for the failed jobs of a run, on the job summary.
 * ci-verdict.mjs is run against a fake GitHub API (a `fetch` handed in), and
 * the script itself is run end to end with a local HTTP server as
 * GITHUB_API_URL. No engine, Docker or network.
 *
 * Run with `node --test .github/ci-verdict.test.mjs`. Nothing is installed.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CAVEAT,
  LABEL_CI,
  LABEL_NO_VERDICT,
  STEP_PATTERNS,
  evidenceFor,
  labelJob,
  readJobs,
  runCiVerdict,
  summaryFor,
} from '../ci-verdict.mjs';
import { classifyFailingStep, classifyFailureLog } from '../vendor/ci-verdict/attribution.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const roots = [];
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const step = (name, conclusion, number = 1) => ({ name, number, status: 'completed', conclusion });
const job = (name, conclusion, steps = [], status = 'completed') => ({ name, status, conclusion, steps });

const JOBS = [
  job('lint', 'success', [step('Run lint', 'success')]),
  job('unit (node 22)', 'failure', [step('Set up job', 'success'), step('Run npm test', 'failure', 2)]),
  job('unit (node 24)', 'cancelled', []),
  job('e2e', 'failure', [step('Install dependencies', 'failure')]),
  job('deploy', 'timed_out', []),
  job('credda', null, [], 'in_progress'),
];

/** The jobs endpoint, in memory. `status` forces an answer; `pages` splits the list. */
function fakeGitHub({ jobs = JOBS, status = null, pageSize = 100 } = {}) {
  const state = { requests: [] };
  state.fetch = async (url, init = {}) => {
    const u = new URL(url);
    state.requests.push({ path: u.pathname, page: u.searchParams.get('page'), auth: init.headers?.authorization, redirect: init.redirect });
    if (status !== null) return new Response(JSON.stringify({ message: 'refused' }), { status });
    if (u.pathname !== '/repos/acme/widgets/actions/runs/7/jobs') return new Response('{}', { status: 404 });
    const page = Number(u.searchParams.get('page'));
    const slice = jobs.slice((page - 1) * pageSize, page * pageSize);
    // A short page ends the listing, so a smaller fake page size is padded to 100.
    const padded = slice.length === pageSize && pageSize < 100 ? [...slice, ...Array(100 - pageSize).fill(job('pad', 'success'))] : slice;
    return new Response(JSON.stringify({ total_count: jobs.length, jobs: padded }), { status: 200 });
  };
  return state;
}

describe('labelJob', () => {
  it('a cancelled job is CI, decided by GitHub\'s documented conclusion', () => {
    const row = labelJob(job('unit (node 24)', 'cancelled'));
    assert.equal(row.label, LABEL_CI);
    assert.equal(row.layer, 'documented');
    assert.equal(row.rule, 'JOB_CANCELLED');
    assert.equal(row.conclusion, 'cancelled');
    assert.equal(evidenceFor(row), "job conclusion: cancelled; rule: JOB\\_CANCELLED (GitHub's documented conclusion values)");
  });

  it('a timed-out job is CI, decided by GitHub\'s documented conclusion', () => {
    const row = labelJob(job('deploy', 'timed_out'));
    assert.equal(row.label, LABEL_CI);
    assert.equal(row.rule, 'JOB_TIMED_OUT');
    assert.match(evidenceFor(row), /^job conclusion: timed\\_out; rule: JOB\\_TIMED\\_OUT /);
    assert.match(row.why, /a test that hangs also times out/);
  });

  it('a job read on its own is never called "the job that ended the run"', () => {
    for (const conclusion of ['cancelled', 'timed_out', 'action_required']) {
      const row = labelJob(job('x', conclusion));
      assert.equal(row.label, LABEL_CI);
      assert.match(row.why, /^GitHub concluded this job as /);
      assert.doesNotMatch(row.why, /ended the run/);
    }
  });

  it('a failed setup step is CI, and cites the step, the rule and the pattern that matched', () => {
    const row = labelJob(job('e2e', 'failure', [step('Install dependencies', 'failure')]));
    assert.equal(row.label, LABEL_CI);
    assert.equal(row.layer, 'heuristic');
    assert.equal(row.rule, 'FAILING_STEP_IS_INFRASTRUCTURE');
    assert.equal(row.step, 'Install dependencies');
    assert.equal(row.pattern, '/^install (the )?(dependencies|deps|packages|toolchain|requirements)\\b/i');
    const evidence = evidenceFor(row);
    assert.ok(evidence.startsWith('job conclusion: failure; failing step: Install dependencies; rule: FAILING\\_STEP\\_IS\\_INFRASTRUCTURE (heuristic), pattern: '));
    assert.ok(evidence.includes('\\/\\^install \\(the \\)\\?\\(dependencies\\|deps'));
  });

  it('a failed step no rule matches is "no verdict", not a claim about the code', () => {
    const row = labelJob(job('unit', 'failure', [step('Run npm test', 'failure')]));
    assert.equal(row.label, LABEL_NO_VERDICT);
    assert.equal(row.rule, null);
    assert.equal(row.step, 'Run npm test');
    assert.equal(evidenceFor(row), 'job conclusion: failure; failing step: Run npm test; no rule matched');
    assert.match(row.why, /does not say which/);
  });

  it('a failed job with no failing step is "no verdict" and says no step was reported', () => {
    const row = labelJob(job('build', 'failure', []));
    assert.equal(row.label, LABEL_NO_VERDICT);
    assert.equal(evidenceFor(row), 'job conclusion: failure; no failing step reported; no rule matched');
  });

  it('a real test failure is never "CI, not the code": failed test step, test output, no runner signature', () => {
    // What a failing test step leaves behind. The jobs API carries the step and
    // not this output; the output is here to show the case is a test failure
    // and that it holds no runner signature ci-verdict knows.
    const output = [
      '> widgets@1.0.0 test',
      '> vitest run',
      ' FAIL  test/cart.test.ts > cart > applies the discount once',
      'AssertionError: expected 90 to be 81',
      ' Test Files  1 failed | 12 passed (13)',
      '      Tests  1 failed | 140 passed (141)',
      'Error: Process completed with exit code 1.',
    ].join('\n');
    assert.equal(classifyFailureLog(output), null, 'the test output must hold no runner signature');

    const names = [
      'Run tests', 'Test', 'npm test', 'Run npm test', 'pnpm test', 'yarn test', 'pytest', 'Run pytest',
      'go test ./...', 'cargo test', 'mvn test', './gradlew test', 'Unit tests', 'Run the test suite',
      // These match a ci-verdict setup pattern by name and still run tests.
      'Checkout flow tests', 'Login tests', 'Cache tests', 'Post-merge tests', 'Installing and testing',
    ];
    for (const name of names) {
      const raw = job('unit', 'failure', [step('Set up job', 'success'), step('Run actions/checkout@v4', 'success', 2), step(name, 'failure', 3), step('Post Run actions/checkout@v4', 'skipped', 4)]);
      const row = labelJob(raw);
      assert.equal(row.label, LABEL_NO_VERDICT, `"${name}" was labelled ${row.label}`);
      assert.equal(row.rule, null);
      assert.equal(row.step, name);
      const text = summaryFor({ jobs: [raw] });
      assert.doesNotMatch(text, /CI, not the code/, `"${name}" reached the summary as CI`);
      assert.match(text, /\*\*no verdict\*\*/);
    }
  });

  it('a test-named step that matches a setup pattern cites the pattern and says why it was not applied', () => {
    const row = labelJob(job('shop', 'failure', [step('Checkout flow tests', 'failure')]));
    assert.notEqual(classifyFailingStep(step('Checkout flow tests', 'failure')), null, 'ci-verdict alone would call this CI');
    assert.equal(row.label, LABEL_NO_VERDICT);
    assert.equal(row.skipped.rule, 'FAILING_STEP_IS_INFRASTRUCTURE');
    assert.equal(row.skipped.testWord, 'tests');
    assert.match(evidenceFor(row), /checkout.* matched, but the name has tests, so rule FAILING\\_STEP\\_IS\\_INFRASTRUCTURE was not applied$/);
  });

  it('every "CI, not the code" row cites a conclusion value, or a step, a rule and a pattern', () => {
    const cases = [
      ...['cancelled', 'timed_out', 'action_required'].map((c) => job('x', c)),
      ...['Set up job', 'Run actions/checkout@v4', 'actions/checkout', 'Setup Node', 'npm ci', 'pnpm install', 'Restore cache', 'Upload artifact', 'Login to GHCR', 'Configure AWS credentials', 'Build and push']
        .map((name) => job('x', 'failure', [step(name, 'failure')])),
    ];
    let ci = 0;
    for (const raw of cases) {
      const row = labelJob(raw);
      if (row.label !== LABEL_CI) continue;
      ci += 1;
      const evidence = evidenceFor(row);
      assert.ok(row.rule, `${raw.conclusion} ${raw.steps[0]?.name}: no rule`);
      assert.ok(evidence.startsWith(`job conclusion: ${row.conclusion.replace('_', '\\_')}; `), evidence);
      assert.match(evidence, /; rule: [A-Z\\_]+ /);
      if (row.layer === 'heuristic') {
        assert.ok(row.step && row.pattern, `${row.step}: no step or pattern`);
        assert.ok(new RegExp(row.pattern.slice(1, -2), 'i').test(row.step), `${row.pattern} does not match ${row.step}`);
        assert.match(evidence, /; failing step: .+; rule: .+ \(heuristic\), pattern: \\\/\\\^/);
      } else {
        assert.equal(row.layer, 'documented');
      }
    }
    assert.equal(ci, cases.length - 1, 'every case but one is CI ("Run actions/checkout@v4" starts with "Run")');
  });

  it('a passed, skipped or running job, and junk, get no label', () => {
    assert.equal(labelJob(job('lint', 'success')), null);
    assert.equal(labelJob(job('docs', 'skipped')), null);
    assert.equal(labelJob(job('credda', null, [], 'in_progress')), null);
    assert.equal(labelJob(null), null);
    assert.equal(labelJob('nope'), null);
    assert.equal(labelJob({ status: 'completed', conclusion: 'failure', steps: 'x' }).label, LABEL_NO_VERDICT);
  });
});

describe('summaryFor', () => {
  it('lists the four finished jobs that did not pass, counts the running one, and carries the caveat', () => {
    const text = summaryFor({ jobs: JOBS });
    assert.match(text, /^### CI failure attribution \(ci-verdict\)/);
    assert.equal(text.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Job') && !l.startsWith('| ---')).length, 4);
    assert.doesNotMatch(text, /\| lint \|/);
    assert.match(text, /1 job\(s\) had not finished/);
    assert.ok(text.includes(CAVEAT));
  });

  it('never says a label is proven', () => {
    for (const text of [summaryFor({ jobs: JOBS }), summaryFor({ jobs: [] }), summaryFor({ jobs: null, problem: 'x' })]) {
      assert.doesNotMatch(text, /\bproven\b|\bproves\b|\bprove\b/i);
    }
  });

  it('escapes a hostile job name so it cannot break the table or form a link', () => {
    const text = summaryFor({ jobs: [job('a | b [x](https://evil.example) <img src=x>\nsecond line', 'cancelled')] });
    const row = text.split('\n').find((l) => l.includes('**CI, not the code**'));
    assert.ok(row.includes('a \\| b \\[x\\]\\(https\\:\\/\\/evil\\.example\\) \\<img src\\=x\\>'));
    assert.doesNotMatch(text, /second line/);
  });

  it('says so when nothing finished without passing', () => {
    assert.match(summaryFor({ jobs: [job('lint', 'success')] }), /No finished job in this run failed/);
  });
});

describe('readJobs', () => {
  it('reads every page with the token, no redirects', async () => {
    const many = Array.from({ length: 150 }, (_, i) => job(`shard ${i}`, 'success'));
    const gh = fakeGitHub({ jobs: many });
    const r = await readJobs({ fetch: gh.fetch, apiUrl: 'https://api.github.test/', token: 't0k', repository: 'acme/widgets', runId: '7' });
    assert.equal(r.jobs.length, 150);
    assert.deepEqual(gh.requests.map((q) => q.page), ['1', '2']);
    assert.ok(gh.requests.every((q) => q.auth === 'Bearer t0k' && q.redirect === 'error'));
  });

  it('says the list was cut off when every page it may read was full', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => job(`shard ${i}`, 'cancelled'));
    const gh = fakeGitHub({ jobs: many });
    const r = await readJobs({ fetch: gh.fetch, token: 't', repository: 'acme/widgets', runId: '7' });
    assert.equal(r.jobs.length, 1000);
    assert.equal(r.truncated, true);
    assert.equal(gh.requests.length, 10);
    assert.match(summaryFor(r), /stops after 1000 jobs/);
    const few = await readJobs({ fetch: fakeGitHub().fetch, token: 't', repository: 'acme/widgets', runId: '7' });
    assert.equal(few.truncated, false);
    assert.doesNotMatch(summaryFor(few), /stops after/);
  });

  it('a 200 whose body is not JSON is no verdict, not a crash', async () => {
    const r = await readJobs({ fetch: async () => new Response('<html>', { status: 200 }), token: 't', repository: 'acme/widgets', runId: '7' });
    assert.equal(r.jobs, null);
    assert.match(r.problem, /answered 200 but the body could not be read/);
  });

  it('a refused request is no verdict, naming the permission', async () => {
    const gh = fakeGitHub({ status: 403 });
    const r = await readJobs({ fetch: gh.fetch, apiUrl: '', token: 't', repository: 'acme/widgets', runId: '7' });
    assert.equal(r.jobs, null);
    assert.match(r.problem, /GitHub answered 403\. The workflow needs `actions: read`/);
  });

  it('a network failure is no verdict and does not throw', async () => {
    const r = await readJobs({ fetch: async () => { throw new TypeError('fetch failed'); }, token: 't', repository: 'acme/widgets', runId: '7' });
    assert.equal(r.jobs, null);
    assert.match(r.problem, /the request to GitHub failed/);
  });

  it('refuses a bad repository or run id without a request', async () => {
    const gh = fakeGitHub();
    for (const repository of ['../x', 'acme/..', 'acme', 'a/b/c']) {
      assert.equal((await readJobs({ fetch: gh.fetch, token: 't', repository, runId: '7' })).jobs, null);
    }
    assert.equal((await readJobs({ fetch: gh.fetch, token: 't', repository: 'acme/widgets', runId: '7/../1' })).jobs, null);
    assert.equal((await readJobs({ fetch: gh.fetch, token: '', repository: 'acme/widgets', runId: '7' })).jobs, null);
    assert.equal(gh.requests.length, 0);
  });
});

describe('runCiVerdict', () => {
  it('off: no request and nothing written', async () => {
    const gh = fakeGitHub();
    const written = [];
    for (const on of ['false', '', 'TRUE', 'yes']) {
      const r = await runCiVerdict({ fetch: gh.fetch, on, token: 't', repository: 'acme/widgets', runId: '7', write: (t) => written.push(t) });
      assert.equal(r, null);
    }
    assert.equal(gh.requests.length, 0);
    assert.equal(written.length, 0);
  });

  it('on: writes the table once', async () => {
    const gh = fakeGitHub();
    const written = [];
    await runCiVerdict({ fetch: gh.fetch, on: 'true', token: 't', repository: 'acme/widgets', runId: '7', write: (t) => written.push(t) });
    assert.equal(written.length, 1);
    assert.match(written[0], /\*\*CI, not the code\*\*/);
    assert.match(written[0], /\*\*no verdict\*\*/);
    assert.doesNotMatch(written[0], /no CI cause found/);
  });
});

/** Runs ci-verdict.mjs as the step does, against a local server standing in for GitHub. */
async function runScript({ on, answer, linked = false }) {
  const server = createServer((req, res) => {
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dir = mkdtempSync(join(tmpdir(), 'ci-verdict-'));
  roots.push(dir);
  const summary = join(dir, 'summary.md');
  if (linked) symlinkSync(ROOT, join(dir, 'action'));
  try {
    const child = spawn(process.execPath, [join(linked ? join(dir, 'action') : ROOT, 'ci-verdict.mjs')], {
      env: {
        PATH: process.env.PATH,
        CREDDA_CI_VERDICT: on,
        GH_TOKEN: 'secret-token-value',
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GITHUB_REPOSITORY: 'acme/widgets',
        GITHUB_RUN_ID: '7',
        GITHUB_STEP_SUMMARY: summary,
      },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const code = await new Promise((resolve) => child.on('close', resolve));
    return { code, out, summary: existsSync(summary) ? readFileSync(summary, 'utf8') : null };
  } finally {
    server.close();
  }
}

describe('the step', () => {
  it('off: summary untouched, exit 0', async () => {
    const r = await runScript({ on: 'false', answer: { status: 200, body: { jobs: JOBS } } });
    assert.equal(r.code, 0);
    assert.equal(r.summary, null);
    assert.match(r.out, /ci-verdict is off/);
  });

  it('on: the table reaches the summary, exit 0', async () => {
    const r = await runScript({ on: 'true', answer: { status: 200, body: { total_count: JOBS.length, jobs: JOBS } } });
    assert.equal(r.code, 0);
    assert.ok(r.summary.includes('| unit \\(node 22\\) | **no verdict** | job conclusion: failure; failing step: Run npm test; no rule matched |'));
    assert.ok(r.summary.includes('| unit \\(node 24\\) | **CI, not the code** |'));
  });

  it('on, in an action directory behind a symlink: the table still reaches the summary', async () => {
    const r = await runScript({ on: 'true', linked: true, answer: { status: 200, body: { total_count: JOBS.length, jobs: JOBS } } });
    assert.equal(r.code, 0);
    assert.match(r.out, /wrote the failure attribution/);
    assert.match(r.summary, /CI failure attribution/);
  });

  it('API error: no verdict on the summary, exit 0, token never printed', async () => {
    const r = await runScript({ on: 'true', answer: { status: 500, body: { message: 'boom' } } });
    assert.equal(r.code, 0);
    assert.ok(r.summary.includes(`**${LABEL_NO_VERDICT}.**`));
    assert.match(r.summary, /GitHub answered 500/);
    assert.doesNotMatch(r.out + r.summary, /secret-token-value/);
  });
});

describe('action.yml and the vendored files', () => {
  const manifest = readFileSync(join(ROOT, 'action.yml'), 'utf8');

  it('the input defaults to off and the step runs only when it is on', () => {
    assert.match(manifest, /\n  ci-verdict:\n(?:    #.*\n)*    description: >-\n(?:      .*\n)+    default: "false"\n/);
    assert.match(manifest, /if: always\(\) && inputs\.ci-verdict == 'true'\n      continue-on-error: true\n/);
    assert.match(manifest, /run: node "\$GITHUB_ACTION_PATH\/ci-verdict\.mjs"/);
  });

  it('the step patterns named on the summary are the vendored list, in order', () => {
    const source = readFileSync(join(ROOT, 'vendor', 'ci-verdict', 'attribution.js'), 'utf8');
    const block = source.slice(source.indexOf('const INFRASTRUCTURE_STEP_PATTERNS = ['), source.indexOf('];', source.indexOf('const INFRASTRUCTURE_STEP_PATTERNS = [')));
    const vendored = block.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('/^')).map((l) => l.replace(/,$/, ''));
    assert.equal(vendored.length, 16);
    assert.deepEqual(STEP_PATTERNS.map(String), vendored);
  });

  it('"no CI cause found" is gone from the code and the docs', () => {
    for (const file of ['ci-verdict.mjs', 'action.yml', 'README.md', 'CHANGELOG.md']) {
      assert.doesNotMatch(readFileSync(join(ROOT, file), 'utf8'), /no CI cause found/i, file);
    }
  });

  it('the vendored files match the digests SYNC.md records', () => {
    const sync = readFileSync(join(ROOT, 'SYNC.md'), 'utf8');
    for (const name of ['attribution.js', 'payload.js']) {
      const digest = createHash('sha256').update(readFileSync(join(ROOT, 'vendor', 'ci-verdict', name))).digest('hex');
      assert.ok(sync.includes(`${digest}  vendor/ci-verdict/${name}`), `${name} does not match SYNC.md`);
    }
  });
});
