// The verdict on one release-canary target. See workflows/release-canary.yml.
//
// `proven`: the report holds a proven prototype pollution, and the output the
// README tells people to gate on says so too. `clean`: no finding, AND the code
// was really exercised. Without the second half an engine that cannot load the
// package would pass as clean, which is the failure this check exists for.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const WANTED = 'PROTOTYPE_POLLUTION';

/** Returns the reasons this target fails; an empty list is a pass. */
export function canaryProblems({ expect, report, count, reach }) {
  const problems = [];
  if (expect !== 'proven' && expect !== 'clean') return [`unknown expectation '${expect}'`];
  if (!Array.isArray(report?.findings)) return ['security.json is missing or has no findings list'];
  const n = report.findings.length;
  if (String(count) !== String(n)) problems.push(`security-findings says '${count}' and security.json holds ${n}`);
  if (expect === 'proven') {
    if (!report.findings.some((f) => f?.class === WANTED)) problems.push(`the known flaw was not proven: ${n} findings, none of class ${WANTED}`);
    return problems;
  }
  if (n !== 0) problems.push(`the fixed version was reported as proven: ${report.findings.map((f) => f?.class).join(', ')}`);
  if (reach === null || typeof reach !== 'object') problems.push('security-reach is missing, so nothing shows the code was tested');
  else if (reach.limited !== false || !(reach.functions >= 1)) problems.push(`the fixed version was not really tested: limited ${reach.limited}, functions ${reach.functions}`);
  return problems;
}

const read = (parse) => { try { return parse(); } catch { return null; } };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { EXPECT, REPORT, COUNT, REACH } = process.env;
  const problems = canaryProblems({
    expect: EXPECT,
    report: read(() => JSON.parse(readFileSync(REPORT, 'utf8'))),
    count: COUNT,
    reach: read(() => JSON.parse(REACH)),
  });
  for (const p of problems) console.log(`::error::${p}`);
  console.log(problems.length === 0 ? `PASS: ${EXPECT}. ${COUNT} proven. reach ${REACH}` : 'FAIL: do not move @v1 to this commit.');
  process.exitCode = problems.length === 0 ? 0 : 1;
}
