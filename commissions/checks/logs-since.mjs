// Operator-owned acceptance check for the logs-since commission, declared as its
// `logs-since` script: the tree may cite it as a criterion but never author it.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MINUTE = 60_000;
const goal = (id, minutesAgo) => ({
  type: 'goal-received',
  at: Date.now() - minutesAgo * MINUTE,
  goalId: id,
  goal: {
    id, type: 'implement', parentId: null, title: `title of ${id}`, spec: {}, intent: 'production', scope: [],
    budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [],
  },
});

const log = join(mkdtempSync(join(tmpdir(), 'logs-since-')), 'events.jsonl');
writeFileSync(log, [goal('older', 30), goal('newer', 1)].map((event) => `${JSON.stringify(event)}\n`).join(''));

const logs = (...args) => {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  const { status, stdout } = spawnSync('npx', ['tsx', 'scripts/corellia.ts', 'logs', log, ...args], { encoding: 'utf8', env });
  return { ok: status === 0, older: stdout.includes('title of older'), newer: stdout.includes('title of newer') };
};

const cases = [
  { args: [], expected: { ok: true, older: true, newer: true } },
  { args: ['--since', '10m'], expected: { ok: true, older: false, newer: true } },
  { args: ['--since', '600s'], expected: { ok: true, older: false, newer: true } },
  { args: ['--since', '1h'], expected: { ok: true, older: true, newer: true } },
  { args: ['--since', '2d'], expected: { ok: true, older: true, newer: true } },
  { args: ['--since', 'yesterday'], expected: { ok: false, older: false, newer: false } },
  { args: ['--since', '10'], expected: { ok: false, older: false, newer: false } },
];

let failed = 0;
for (const { args, expected } of cases) {
  const actual = logs(...args);
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  if (!pass) failed++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} logs ${args.join(' ')} -> ${JSON.stringify(actual)}${pass ? '' : ` (expected ${JSON.stringify(expected)})`}`);
}

console.log(`${cases.length - failed}/${cases.length} cases passed`);
process.exit(failed === 0 ? 0 : 1);
