// Which failed jobs in this run look like CI trouble rather than the code.
// Off by default; `ci-verdict: 'true'` turns it on.
//
// The rules:
//   * It reads the jobs of THIS workflow run from GitHub's REST API with the
//     step's token, and nothing else. No log is downloaded and nothing is rerun.
//   * Each job that finished without passing gets one of two labels:
//       - "CI, not the code": a ci-verdict rule matched. Either GitHub's own job
//         conclusion is one ci-verdict reads as not a failure of the code
//         (cancelled, timed_out, action_required), or the failing step's name
//         matched one of ci-verdict's setup patterns (checkout, install, cache).
//         The second is a heuristic. Every such row cites, in its Evidence
//         column, the conclusion value or the step name, the rule and the
//         pattern that matched.
//       - "no verdict": no rule matched, or the jobs could not be read. That is
//         not a claim that the code is at fault, and not a claim that it is not.
//   * A failing step whose name also names tests ("Checkout flow tests") is
//     never labelled CI from its name, even when a setup pattern matches it.
//     That check only ever takes a CI label away.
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

import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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
export const LABEL_NO_VERDICT = 'no verdict';

/**
 * ci-verdict's step-name patterns, in its order, copied so a row can name the
 * one that matched. ci-verdict does not export its list. The decision is still
 * ci-verdict's own classifyFailingStep(); this list only names the pattern.
 * .github/ci-verdict.test.mjs fails if it differs from the vendored file.
 */
export const STEP_PATTERNS = [
  /^set up job\b/i,
  /^complete job\b/i,
  /^post\b/i,
  /^(actions\/)?checkout\b/i,
  /^check ?out\b/i,
  /^set ?up[ -](node|python|java|go|ruby|dotnet|\.net|rust|php|xcode|jdk|msbuild|qemu|buildx|docker)\b/i,
  /^install (the )?(dependencies|deps|packages|toolchain|requirements)\b/i,
  /^installing\b/i,
  /^(npm|pnpm|yarn|bun|pip|pipenv|poetry|bundle|cargo|composer|go mod|gradle|mvn|maven) (ci|install|fetch|download|restore|sync)\b/i,
  /^restore (the )?(dependencies|packages|cache)\b/i,
  /^(restore|save|warm|prime)?[ -]?cache\b/i,
  /^(upload|download)[ -]artifact\b/i,
  /^(upload|download) (the )?artifacts?\b/i,
  /^(log ?in|login|authenticate)\b/i,
  /^configure (aws|gcp|azure|google) credentials\b/i,
  /^(docker )?(build and push|push image)\b/i,
];

/**
 * Words that say a step runs tests. A failing step whose name has one is never
 * labelled CI from its name: "Checkout flow tests" and "Login tests" match
 * ci-verdict's setup patterns and are test steps. This only removes CI labels.
 */
export const TEST_WORDS = /\b(tests?|testing|specs?|e2e|pytest|jest|vitest|mocha|cypress|playwright|rspec|junit|phpunit)\b/i;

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
 *
 * The row carries the facts its Evidence column cites: the job's `conclusion`
 * as GitHub sent it, the failing `step` name, and the ci-verdict `rule` (its
 * reason code) and step-name `pattern` that decided. `rule` is set exactly when
 * the label is "CI, not the code". `skipped` is set when a step rule matched
 * but was not applied, and says why.
 */
export function labelJob(raw) {
  const status = raw !== null && typeof raw === 'object' ? raw.status : undefined;
  const job = jobFactsFrom(raw);
  if (status !== 'completed' || job.conclusion === null || !NOT_PASSED.has(job.conclusion)) return null;

  const row = { name: job.name ?? '(unnamed job)', conclusion: job.conclusion, step: null, rule: null, pattern: null, layer: null, skipped: null };
  const outcome = classifyJobOutcome([job]);
  if (!outcome.attributable) {
    return { ...row, label: LABEL_CI, why: JOB_WHY[outcome.reason] ?? outcome.explanation, layer: outcome.layer, rule: outcome.reason };
  }

  row.step = findFailedStep(job)?.name ?? null;
  const byStep = classifyFailingStep(findFailedStep(job));
  if (byStep === null) {
    return {
      ...row,
      label: LABEL_NO_VERDICT,
      why:
        row.step === null
          ? 'the job failed and GitHub reported no failing step, so no rule had anything to read'
          : 'no ci-verdict rule matched the job conclusion or the failing step. The cause may be the code, its tests or the CI, and this label does not say which',
    };
  }

  const pattern = STEP_PATTERNS.find((p) => p.test(row.step.trim()));
  const testWord = TEST_WORDS.exec(row.step)?.[0];
  if (pattern !== undefined && testWord === undefined) {
    return { ...row, label: LABEL_CI, why: byStep.explanation, layer: byStep.layer, rule: byStep.reason, pattern: String(pattern) };
  }
  return {
    ...row,
    label: LABEL_NO_VERDICT,
    skipped: { rule: byStep.reason, pattern: pattern === undefined ? null : String(pattern), testWord: testWord ?? null },
    why:
      testWord !== undefined
        ? 'the failing step\'s name matched a ci-verdict setup pattern but also names tests, so it may be the step that runs the tests and its name is not used as evidence'
        : 'ci-verdict read the failing step as setup, but the pattern that matched could not be named, so no label is given that cannot cite it',
  };
}

/** The Evidence column: the exact values each label rests on. */
export function evidenceFor(row) {
  const parts = [`job conclusion: ${plain(row.conclusion)}`];
  if (row.label === LABEL_CI && row.layer === 'documented') {
    parts.push(`rule: ${plain(row.rule)} (GitHub's documented conclusion values)`);
    return parts.join('; ');
  }
  parts.push(row.step === null ? 'no failing step reported' : `failing step: ${plain(row.step, 120)}`);
  if (row.label === LABEL_CI) {
    parts.push(`rule: ${plain(row.rule)} (heuristic), pattern: ${plain(row.pattern)}`);
  } else if (row.skipped === null) {
    parts.push('no rule matched');
  } else if (row.skipped.testWord !== null) {
    const which = row.skipped.pattern === null ? 'a pattern' : `pattern ${plain(row.skipped.pattern)}`;
    parts.push(`${which} matched, but the name has ${plain(row.skipped.testWord)}, so rule ${plain(row.skipped.rule)} was not applied`);
  } else {
    parts.push(`rule ${plain(row.skipped.rule)} matched, but the pattern could not be named, so it was not applied`);
  }
  return parts.join('; ');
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
    lines.push('| Job | Label | Evidence | Why |', '| --- | --- | --- | --- |');
    for (const row of rows.slice(0, MAX_LISTED)) {
      lines.push(`| ${plain(row.name, 120)} | **${row.label}** | ${evidenceFor(row)} | ${row.why} |`);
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
// Compared by real path, as launcher/fetch-engine.mjs does: Node resolves a symlink in `import.meta.url` and not in
// `argv[1]`, so on a runner whose action directory is behind one the step did nothing and said nothing.
function isMainModule() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (process.argv[1] !== undefined && isMainModule()) {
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
