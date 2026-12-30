/**
 * live:knowledge — what mapping a repo first costs, and what it buys (ADR-065).
 *
 * Runs one reviewed commission four times on the same commit: a first and a second
 * run with the coverage gate, and a first and a second run without it. Each side
 * has a log of its own that starts empty, so the first run with the gate learns the
 * repo, the second reuses what it learned, and neither side sees the other's.
 * Prints cost, time, and criteria passed for each, read from the event logs.
 *
 * OPERATOR-RUN: it spends real money, at most four times the commission's ceiling.
 * Nothing is pushed and no pull request is opened; the work stays on `tree/*`
 * branches of the target repo.
 *
 * Run:
 *   export OPENROUTER_API_KEY=sk-or-...
 *   npm run live:knowledge -- <commission-id>
 *
 * Environment:
 *   KNOWLEDGE_REPO_ROOT   run on this checkout instead of the commission's own
 *   KNOWLEDGE_RUNS=1      only the first run of each side (default 2)
 *
 * Print the table again from the logs of an earlier comparison, at no cost:
 *   npm run live:knowledge -- --report out/knowledge-<commission-id>/<stamp>
 *
 * The gate asks for a dive into each existing region the commission's scope names,
 * and for whole-repo maps only when nothing in the split is scoped. A commission
 * whose scope does not exist yet gives it nothing to learn, and so nothing to compare.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { assertGitRepo, buildLiveEngine, requireEnv } from '../src/daemon/live-engine.js';
import { loadDotEnv } from '../src/env.js';
import { JsonlEventStore } from '../src/eventlog/jsonl-store.js';
import { projectKnowledgeRun, renderKnowledgeComparison } from '../src/eventlog/knowledge-comparison.js';
import { InMemoryEventStore } from '../src/eventlog/memory-store.js';
import { Listener } from '../src/listener/listener.js';
import type { CommissionDoc } from '../commissions/types.js';
import { loadCommissionDoc, REPO_SCRIPTS } from './commission-doc.js';

const SIDES = [
  { name: 'with', knowledge: true },
  { name: 'without', knowledge: false },
] as const;
const RUNS = ['first', 'second'] as const;

const logPath = (dir: string, side: string): string => join(dir, `${side}.jsonl`);

/** Print the comparison held by the logs in `dir`. */
async function report(dir: string): Promise<void> {
  const runs = [];
  for (const { name } of SIDES) {
    if (!existsSync(logPath(dir, name))) continue;
    const events = await new JsonlEventStore(logPath(dir, name)).list();
    const roots = events.flatMap((e) => (e.type === 'goal-received' && e.goal.parentId === null ? [e.goalId] : []));
    runs.push(...[...new Set(roots)].map((root, index) => ({ label: `${name} the gate, ${RUNS[index] ?? `run ${index + 1}`} run`, run: projectKnowledgeRun(events, root) })));
  }
  if (runs.length === 0) throw new Error(`no runs were recorded in ${dir}`);
  console.log(`\n${renderKnowledgeComparison(runs)}\n`);
  console.log(`Logs: ${dir}\n`);
}

/** Run the commission on both sides, the first runs before the second ones. */
async function compare(doc: CommissionDoc, repoRoot: string, dir: string, runs: number): Promise<void> {
  const sides = SIDES.map(({ name, knowledge }) => {
    const store = new JsonlEventStore(logPath(dir, name));
    const engine = buildLiveEngine({
      store,
      // What one side remembers about how to work must not help the other.
      sharedStore: new InMemoryEventStore(),
      sandbox: { repoRoot, declaredScripts: REPO_SCRIPTS },
      knowledge,
    });
    return { name, listener: new Listener({ engine, store, repoRoot, unattended: true }) };
  });

  const stamp = Date.now().toString(36);
  for (const run of RUNS.slice(0, runs)) {
    for (const { name, listener } of sides) {
      console.log(`${run} run ${name} the gate ...`);
      const { blockers } = await listener.commission({
        ...doc.commission,
        id: `${doc.commission.id}-${name}-${run}-${stamp}`,
        repoRoot,
        spendCeilingUsd: doc.ceilingUsd,
      });
      console.log(blockers.length === 0 ? '  delivered' : `  blocked: ${blockers[0]}`);
    }
  }
}

loadDotEnv();
const [target, reportDir] = process.argv.slice(2);
if (target === '--report' && reportDir !== undefined) {
  await report(reportDir);
} else if (target === undefined || target.startsWith('-')) {
  console.error('Usage: npm run live:knowledge -- <commission-id> | --report <dir>');
  process.exitCode = 1;
} else {
  requireEnv('OPENROUTER_API_KEY');
  const doc = await loadCommissionDoc(target);
  const repoRoot = resolve(process.env['KNOWLEDGE_REPO_ROOT'] ?? doc.commission.repoRoot ?? doc.repoRoot ?? process.cwd());
  assertGitRepo(repoRoot, 'live:knowledge');
  const runs = process.env['KNOWLEDGE_RUNS'] === '1' ? 1 : 2;
  const dir = join('out', `knowledge-${target}`, new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });

  console.log(`Commission: ${target}, on ${repoRoot}`);
  console.log(`It spends real money: at most $${(doc.ceilingUsd * runs * SIDES.length).toFixed(2)} in ${runs * SIDES.length} runs.\n`);
  try {
    await compare(doc, repoRoot, dir, runs);
  } finally {
    await report(dir);
  }
}
