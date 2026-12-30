/**
 * A commission run end to end with a scripted brain: the real listener, engine,
 * goal types and gates against a real git repo. Tests say what the repo holds,
 * what the criteria author froze, and what each round's builder writes.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { ScriptedBrain, type Script } from '../../src/brains/scripted.js';
import type { Brain, StepOutput } from '../../src/contract/brain.js';
import type { CommissionInput } from '../../src/contract/brief.js';
import type { ChildPlan, Decision } from '../../src/contract/decision.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import type { SandboxConfig } from '../../src/engine/assembly.js';
import { Engine } from '../../src/engine/engine.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import type { AcceptanceCheck } from '../../src/library/acceptance-criteria.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { Listener } from '../../src/listener/listener.js';

type Files = Record<string, string>;
type ListenerOptions = ConstructorParameters<typeof Listener>[0];

const USAGE = { promptTokens: 1, completionTokens: 1, costUsd: 0 };
export const PASS = { pass: true, findings: [] };

export function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8', stdio: 'pipe' }).trim();
}

/** A git repo holding `files` in one commit. Remove it with the returned `remove`. */
export function fixtureRepo(files: Files): { repo: string; remove: () => void } {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'commission-tree-')));
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  for (const [path, content] of Object.entries({ 'README.md': '# fixture\n', ...files })) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'fixture');
  return { repo, remove: () => rmSync(repo, { recursive: true, force: true }) };
}

export function childPlan(localId: string, type: string, over: Partial<ChildPlan> = {}): ChildPlan {
  return { localId, type, title: localId, spec: {}, dependsOn: [], scope: ['src/'], budgetShare: 0.4, ...over };
}

export const splitInto = (...children: ChildPlan[]): Decision => ({ kind: 'split', children });

/** The criteria author's turn: one criterion per check, named by its key. */
export function freezeCriteria(checks: Record<string, AcceptanceCheck>): StepOutput[] {
  const criteria = Object.entries(checks).map(([id, check]) => ({ id, claim: `${id} holds`, check }));
  return [
    { kind: 'artifact', artifact: { kind: 'text', text: JSON.stringify({ criteria }) }, usage: USAGE },
  ];
}

/** A builder's turns: write each file through the broker, then emit them. */
export function writeFiles(files: Files): StepOutput[] {
  return [
    {
      kind: 'tool-calls',
      calls: Object.entries(files).map(([path, content]) => ({
        id: `write-${path}`,
        name: 'write_file',
        args: { path, content },
      })),
      usage: USAGE,
    },
    {
      kind: 'artifact',
      artifact: { kind: 'files', files: Object.entries(files).map(([path, content]) => ({ path, content })) },
      usage: USAGE,
    },
  ];
}

/** Round 0 authors the criteria and builds; every later round builds again. The builders own `scope`. */
export function buildScript(checks: Record<string, AcceptanceCheck>, rounds: Files[], scope = ['src/']): Script {
  const builder = (round: number): string => `build-${round}`;
  return {
    decide: {
      'deliver-intent': rounds.map((_files, round) =>
        splitInto(
          ...(round === 0 ? [childPlan('criteria', 'author-acceptance-criteria', { scope })] : []),
          childPlan(builder(round), 'implement', { scope, ...(round === 0 ? { dependsOn: ['criteria'] } : {}) }),
        ),
      ),
    },
    judge: { 'deliver-intent': [PASS], implement: [PASS] },
    step: {
      criteria: freezeCriteria(checks),
      ...Object.fromEntries(rounds.map((files, round) => [builder(round), writeFiles(files)])),
    },
  };
}

export function commissionFor(over: Partial<CommissionInput> = {}): CommissionInput {
  return {
    id: 'shop',
    title: 'Print a receipt',
    spec: { description: 'A function that prints a receipt for a basket.' },
    scope: ['src/'],
    budget: { attempts: 2, tokens: 1_000_000, toolCalls: 200, wallClockMs: 300_000 },
    ...over,
  };
}

/** The front door over a real engine bound to `repo`. */
export function frontDoor(
  repo: string,
  brain: Script | Brain,
  over: {
    sandbox?: Partial<SandboxConfig>;
    listener?: Partial<ListenerOptions>;
    store?: InMemoryEventStore;
    now?: () => number;
  } = {},
) {
  const store = over.store ?? new InMemoryEventStore();
  const clock = over.now !== undefined ? { now: over.now } : {};
  const engine = new Engine({
    registry: createRegistry(starterTypes()),
    brain: 'judge' in brain && typeof brain.judge === 'function' ? (brain as Brain) : new ScriptedBrain(brain as Script),
    store,
    memory: { query: async () => [] },
    sandbox: { repoRoot: repo, declaredScripts: {}, ...over.sandbox },
    ...clock,
  });
  const listener = new Listener({ engine, store, repoRoot: repo, ...clock, ...over.listener });
  const eventsOf = async <T extends FactoryEvent['type']>(type: T): Promise<Extract<FactoryEvent, { type: T }>[]> =>
    (await store.list({ type })) as Extract<FactoryEvent, { type: T }>[];
  return { store, engine, listener, eventsOf };
}
