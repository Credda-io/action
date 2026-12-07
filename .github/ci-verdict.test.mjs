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
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CAVEAT, LABEL_CI, LABEL_NO_CAUSE, LABEL_NO_VERDICT, labelJob, readJobs, runCiVerdict, summaryFor } from '../ci-verdict.mjs';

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
    assert.equal(row.reason, 'JOB_CANCELLED');
    assert.equal(row.evidence, 'cancelled');
  });

  it('a timed-out job is CI, decided by GitHub\'s documented conclusion', () => {
    const row = labelJob(job('deploy', 'timed_out'));
    assert.equal(row.label, LABEL_CI);
    assert.equal(row.reason, 'JOB_TIMED_OUT');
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

  it('a failed setup step is CI, and says the heuristic decided', () => {
    const row = labelJob(job('e2e', 'failure', [step('Install dependencies', 'failure')]));
    assert.equal(row.label, LABEL_CI);
    assert.equal(row.layer, 'heuristic');
    assert.equal(row.reason, 'FAILING_STEP_IS_INFRASTRUCTURE');
    assert.equal(row.evidence, 'Install dependencies');
  });

  it('a failed test step is "no CI cause found", not a claim about the code', () => {
    const row = labelJob(job('unit', 'failure', [step('Run npm test', 'failure')]));
    assert.equal(row.label, LABEL_NO_CAUSE);
    assert.equal(row.layer, null);
    assert.equal(row.evidence, 'Run npm test');
    assert.match(row.why, /does not say which/);
  });

  it('a passed, skipped or running job, and junk, get no label', () => {
    assert.equal(labelJob(job('lint', 'success')), null);
    assert.equal(labelJob(job('docs', 'skipped')), null);
    assert.equal(labelJob(job('credda', null, [], 'in_progress')), null);
    assert.equal(labelJob(null), null);
    assert.equal(labelJob('nope'), null);
    assert.equal(labelJob({ status: 'completed', conclusion: 'failure', steps: 'x' }).label, LABEL_NO_CAUSE);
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
    assert.match(written[0], /\*\*no CI cause found\*\*/);
  });
});

/** Runs ci-verdict.mjs as the step does, against a local server standing in for GitHub. */
async function runScript({ on, answer }) {
  const server = createServer((req, res) => {
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dir = mkdtempSync(join(tmpdir(), 'ci-verdict-'));
  roots.push(dir);
  const summary = join(dir, 'summary.md');
  try {
    const child = spawn(process.execPath, [join(ROOT, 'ci-verdict.mjs')], {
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
    assert.ok(r.summary.includes('| unit \\(node 22\\) | **no CI cause found** |'));
    assert.ok(r.summary.includes('| unit \\(node 24\\) | **CI, not the code** |'));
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

  it('the vendored files match the digests SYNC.md records', () => {
    const sync = readFileSync(join(ROOT, 'SYNC.md'), 'utf8');
    for (const name of ['attribution.js', 'payload.js']) {
      const digest = createHash('sha256').update(readFileSync(join(ROOT, 'vendor', 'ci-verdict', name))).digest('hex');
      assert.ok(sync.includes(`${digest}  vendor/ci-verdict/${name}`), `${name} does not match SYNC.md`);
    }
  });
});
