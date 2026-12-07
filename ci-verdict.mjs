// Which failed jobs in this run look like CI trouble rather than the code.
// Off by default; `ci-verdict: 'true'` turns it on.
//
// The rules:
//   * It reads the jobs of THIS workflow run from GitHub's REST API with the
//     step's token, and nothing else. No log is downloaded and nothing is rerun.
//   * Each job that finished without passing gets one of three labels:
//       - "CI, not the code": ci-verdict rejected it. Either GitHub's own job
//         conclusion says so (cancelled, timed out, waiting on approval), or the
//         failing step's name reads as setup (checkout, install, cache). The
//         second is a heuristic and the table says which one decided.
//       - "no CI cause found": the job failed and neither check fired. That is
//         not a claim that the code is at fault.
//       - "no verdict": the jobs could not be read.
//   * Jobs still running when this step runs, this one included, are not read.
//     Put this action in a job that `needs:` the jobs you want labelled.
//   * It writes only to the job summary. It never comments, never reruns
//     anything and never fails the job: every failure is one line and exit 0.
//
// The decisions are ci-verdict's own functions, vendored unchanged under
// vendor/ci-verdict/ (see SYNC.md for the commit and digests). ci-verdict's
// README says it has never been measured against labelled real runs, and the
// summary says so too.
//
// Everything here except the last block is a function of values plus a `fetch`
// handed in, so .github/ci-verdict.test.mjs runs it against a fake GitHub API.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { classifyFailingStep, classifyJobOutcome, findFailedStep } from './vendor/ci-verdict/attribution.js';
import { jobFactsFrom } from './vendor/ci-verdict/payload.js';
import { plain } from './findings.mjs';

const TIMEOUT_MS = 10_000;
/** The most job pages read: 10 pages of 100. */
const MAX_PAGES = 10;
/** The most jobs listed in the table. The rest are counted. */
export const MAX_LISTED = 50;

/** Job conclusions that are not a pass. `success`, `skipped` and `neutral` are left out. */
const NOT_PASSED = new Set(['failure', 'cancelled', 'timed_out', 'action_required']);

export const LABEL_CI = 'CI, not the code';
export const LABEL_NO_CAUSE = 'no CI cause found';
export const LABEL_NO_VERDICT = 'no verdict';

export const CAVEAT =
  'Labels come from GitHub\'s job data for this run, read by ci-verdict. Nothing was rerun, so each label ' +
  'is a reading of that data and not the result of running anything. ci-verdict has not been measured ' +
  'against labelled real runs.';

/**
 * ci-verdict's own sentences for these reasons describe "the job that ended the
 * run", because it classifies a whole run. Here each job is read on its own,
 * where that is not true, so these say the same thing about one job.
 */
const JOB_WHY = {
  JOB_CANCELLED:
    'GitHub concluded this job as cancelled, not failed: something stopped it before it finished, such as a failing sibling job in a matrix, a newer run or a person',
  JOB_TIMED_OUT:
    'GitHub concluded this job as timed out, not failed: it ran past its time limit. ci-verdict counts that against the runner budget, though a test that hangs also times out',
  JOB_NEEDS_ACTION: 'GitHub concluded this job as waiting on an approval or an integration, not failed',
};

/**
 * One label for one job object from GitHub's jobs listing, or null when the job
 * is still running or passed. Never throws: a malformed job reads as no facts.
 */
export function labelJob(raw) {
  const status = raw !== null && typeof raw === 'object' ? raw.status : undefined;
  const job = jobFactsFrom(raw);
  if (status !== 'completed' || job.conclusion === null || !NOT_PASSED.has(job.conclusion)) return null;

  const name = job.name ?? '(unnamed job)';
  const outcome = classifyJobOutcome([job]);
  if (!outcome.attributable) {
    const why = JOB_WHY[outcome.reason] ?? outcome.explanation;
    return { name, label: LABEL_CI, why, layer: outcome.layer, evidence: job.conclusion, reason: outcome.reason };
  }

  const step = findFailedStep(job);
  const byStep = classifyFailingStep(step);
  if (byStep !== null) {
    return { name, label: LABEL_CI, why: byStep.explanation, layer: byStep.layer, evidence: byStep.evidence, reason: byStep.reason };
  }

  return {
    name,
    label: LABEL_NO_CAUSE,
    why:
      step === null
        ? 'the job failed and GitHub reported no failing step, so there was nothing for the step check to read'
        : 'the failing step is not one ci-verdict reads as setup; the cause may be the code or its tests, and this label does not say which',
    layer: null,
    evidence: step?.name ?? null,
    reason: null,
  };
}

function decidedBy(row) {
  if (row.layer === 'documented') return `GitHub's job conclusion: ${plain(row.evidence ?? 'not stated')}`;
  if (row.layer === 'heuristic') return `failing step's name (heuristic): ${plain(row.evidence ?? 'not stated')}`;
  return row.evidence === null ? 'no failing step reported' : `failing step: ${plain(row.evidence)}`;
}

/**
 * The job summary section. `jobs` is the raw list GitHub returned, or null when
 * it could not be read; `problem` is then the one line saying why.
 */
export function summaryFor({ jobs, problem = '', truncated = false }) {
  const lines = ['### CI failure attribution (ci-verdict)', ''];
  if (!Array.isArray(jobs)) {
    lines.push(`**${LABEL_NO_VERDICT}.** ${problem}`, '', CAVEAT, '');
    return lines.join('\n');
  }

  const rows = jobs.map(labelJob).filter((row) => row !== null);
  const running = jobs.filter((job) => job?.status !== 'completed').length;

  if (rows.length === 0) {
    lines.push('No finished job in this run failed, was cancelled or timed out when this step read the jobs.', '');
  } else {
    lines.push('| Job | Label | Why | Decided by |', '| --- | --- | --- | --- |');
    for (const row of rows.slice(0, MAX_LISTED)) {
      lines.push(`| ${plain(row.name, 120)} | **${row.label}** | ${row.why} | ${decidedBy(row)} |`);
    }
    lines.push('');
    if (rows.length > MAX_LISTED) lines.push(`${rows.length - MAX_LISTED} more job(s) are not listed.`, '');
  }
  if (truncated) {
    lines.push(`This step stops after ${MAX_PAGES * 100} jobs, and GitHub listed that many for this run. Any later jobs were not read and are not labelled.`, '');
  }
  if (running > 0) {
    lines.push(`${running} job(s) had not finished when this step read the jobs, this one included, and are not labelled.`, '');
  }
  lines.push(CAVEAT, '');
  return lines.join('\n');
}

function refused(status, said) {
  if (status === 0) return `The jobs of this run could not be read: the request to GitHub failed (${plain(said ?? 'Error', 80)}).`;
  const why = status === 403 || status === 404 ? ' The workflow needs `actions: read` in its permissions block.' : '';
  return `The jobs of this run could not be read: GitHub answered ${status}.${why}`;
}

/**
 * Reads every job of the latest attempt of a run, up to MAX_PAGES pages.
 * Returns `{ jobs, truncated }` or `{ jobs: null, problem }`. Never throws.
 */
export async function readJobs({ fetch, apiUrl, token, repository, runId, timeoutMs = TIMEOUT_MS }) {
  if (!token) return { jobs: null, problem: 'The jobs of this run could not be read: no GitHub token reached this step.' };
  const parts = String(repository).split('/');
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9._-]+$/.test(part) || /^\.+$/.test(part))) {
    return { jobs: null, problem: 'The jobs of this run could not be read: GITHUB_REPOSITORY is not owner/name.' };
  }
  if (!/^\d+$/.test(String(runId))) return { jobs: null, problem: 'The jobs of this run could not be read: GITHUB_RUN_ID is not a number.' };

  const api = String(apiUrl || 'https://api.github.com').replace(/\/+$/, '');
  const all = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    let status = 0;
    let body = null;
    try {
      const response = await fetch(`${api}/repos/${repository}/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`, {
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'credda-action',
        },
      });
      status = response.status;
      body = JSON.parse(await response.text());
    } catch (error) {
      if (status === 0) {
        const code = error?.cause?.code ?? error?.code;
        return { jobs: null, problem: refused(0, `${error?.name ?? 'Error'}${code ? ` ${code}` : ''}`) };
      }
      if (status === 200) return { jobs: null, problem: 'The jobs of this run could not be read: GitHub answered 200 but the body could not be read as JSON.' };
    }
    if (status !== 200) return { jobs: null, problem: refused(status) };
    const jobs = Array.isArray(body?.jobs) ? body.jobs : null;
    if (jobs === null) return { jobs: null, problem: 'The jobs of this run could not be read: GitHub answered 200 without a jobs list.' };
    all.push(...jobs);
    if (jobs.length < 100) return { jobs: all, truncated: false };
  }
  // Every page was full, so there may be more jobs than were read.
  return { jobs: all, truncated: true };
}

/** The whole step, given its environment and a fetch. Returns the summary text it wrote. */
export async function runCiVerdict({ fetch, on, token, apiUrl, repository, runId, write }) {
  if (on !== 'true') return null;
  const { jobs, problem, truncated } = await readJobs({ fetch, apiUrl, token, repository, runId });
  const text = summaryFor({ jobs, problem, truncated });
  write(text);
  return text;
}

// The step. Exits 0 on every path, including a crash in the code above.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const summaryPath = process.env.GITHUB_STEP_SUMMARY ?? '';
    const text = await runCiVerdict({
      fetch: globalThis.fetch,
      on: process.env.CREDDA_CI_VERDICT ?? 'false',
      token: process.env.GH_TOKEN ?? '',
      apiUrl: process.env.GITHUB_API_URL ?? 'https://api.github.com',
      repository: process.env.GITHUB_REPOSITORY ?? '',
      runId: process.env.GITHUB_RUN_ID ?? '',
      write: (t) => (summaryPath === '' ? process.stdout.write(`${t}\n`) : appendFileSync(summaryPath, `${t}\n`)),
    });
    if (text === null) console.log('ci-verdict is off, so no job was read.');
    else if (text.includes(`**${LABEL_NO_VERDICT}.**`)) console.log('ci-verdict: no verdict, the jobs could not be read. The job summary says why. This run is unaffected.');
    else console.log('ci-verdict: wrote the failure attribution to the job summary.');
  } catch (error) {
    console.log(`ci-verdict did not run: ${plain(error?.name ?? 'Error', 80)}. This run is unaffected.`);
  }
  process.exit(0);
}
