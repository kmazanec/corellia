// Operator-owned acceptance check for the example-cron-next commission, declared
// as its `cron-check` script. The tree may run it but never author it.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const CLI = 'examples/cron-next/cli.mjs';
const TIMEOUT_MS = 2_000;

/** [expression, from, count, expected lines or exit code]. 1 January 2027 is a Friday. */
const cases = [
  ['*/15 * * * *', '2027-01-01T00:07:00Z', 3, ['2027-01-01T00:15Z', '2027-01-01T00:30Z', '2027-01-01T00:45Z']],
  ['0 0 * * *', '2027-01-01T00:00:00Z', 1, ['2027-01-02T00:00Z']], // strictly after
  ['0 0 * * *', '2026-12-31T23:59:59.999Z', 1, ['2027-01-01T00:00Z']],
  ['10-50/20 9 * * *', '2027-01-01T09:10:30Z', 3, ['2027-01-01T09:30Z', '2027-01-01T09:50Z', '2027-01-02T09:10Z']],
  ['0 9 1,15 * *', '2027-01-01T09:00:00Z', 2, ['2027-01-15T09:00Z', '2027-02-01T09:00Z']],
  ['0 9 * jan-Mar mon', '2027-01-25T10:00:00Z', 2, ['2027-02-01T09:00Z', '2027-02-08T09:00Z']],
  ['0 0 * * 7', '2027-01-01T00:00:00Z', 2, ['2027-01-03T00:00Z', '2027-01-10T00:00Z']],
  ['0 0 * * FRI-7', '2027-01-01T00:00:00Z', 4, ['2027-01-02T00:00Z', '2027-01-03T00:00Z', '2027-01-08T00:00Z', '2027-01-09T00:00Z']],
  ['0 0 13 * FRI', '2027-01-08T00:00:00Z', 3, ['2027-01-13T00:00Z', '2027-01-15T00:00Z', '2027-01-22T00:00Z']], // either day field
  ['0 0 */2 * MON', '2027-01-01T00:00:00Z', 2, ['2027-01-11T00:00Z', '2027-01-25T00:00Z']], // a starred step still limits its field
  ['30 4 31 * *', '2027-01-31T04:30:00Z', 2, ['2027-03-31T04:30Z', '2027-05-31T04:30Z']],
  ['0 0 29 2 *', '2096-03-01T00:00:00Z', 1, ['2104-02-29T00:00Z']], // 2100 is not a leap year
  ['0 0 30 2 *', '2027-01-01T00:00:00Z', 1, 3],
  ['0 0 31 4,6,9,11 *', '2027-01-01T00:00:00Z', 1, 3],
  ['60 * * * *', '2027-01-01T00:00:00Z', 1, 2],
  ['* * * *', '2027-01-01T00:00:00Z', 1, 2],
  ['* * 0 * *', '2027-01-01T00:00:00Z', 1, 2],
  ['*/0 * * * *', '2027-01-01T00:00:00Z', 1, 2],
  ['50-10 * * * *', '2027-01-01T00:00:00Z', 1, 2],
  ['1.5 * * * *', '2027-01-01T00:00:00Z', 1, 2],
  ['5, * * * *', '2027-01-01T00:00:00Z', 1, 2],
  ['0 0 * MON *', '2027-01-01T00:00:00Z', 1, 2],
];

if (!existsSync(CLI)) {
  console.error(`FAIL: ${CLI} does not exist`);
  process.exit(1);
}

let failed = 0;
for (const [expression, from, count, expected] of cases) {
  const run = spawnSync(process.execPath, [CLI, expression, from, String(count)], { encoding: 'utf8', timeout: TIMEOUT_MS });
  const [stdout, status] = Array.isArray(expected) ? [`${expected.join('\n')}\n`, 0] : ['', expected];
  const label = `"${expression}" after ${from}, ${count}`;
  if (run.stdout === stdout && run.status === status) {
    console.log(`ok   ${label}`);
    continue;
  }
  failed += 1;
  const got = run.status === null ? 'no answer within two seconds' : `exit ${run.status}, ${JSON.stringify(run.stdout)}`;
  console.log(`FAIL ${label}: expected exit ${status}, ${JSON.stringify(stdout)}; got ${got}`);
}

console.log(`${cases.length - failed}/${cases.length} cases passed`);
process.exit(failed === 0 ? 0 : 1);
