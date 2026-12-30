/**
 * What CI says of a commit: GitHub's check runs, and the commit statuses that
 * other CI reports. Each name counts once, with its latest result.
 */

import type { CheckSnapshot } from '../factory.js';
import type { CheckOutputs } from './check-output.js';
import type { RepoReads } from './repo-reads.js';

export interface RawCheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  app: { slug?: string } | null;
  output: { title: string | null; summary: string | null; text: string | null; annotations_count: number };
}
interface RawStatus {
  context: string;
  state: string;
  description: string | null;
  updated_at: string;
}

/** One result under a name, and what it came from. */
type Result = Pick<CheckSnapshot, 'name' | 'state'> & { began: number; finishedAt: number | null } & ({ run: RawCheckRun } | { said: string });

const FAILED: ReadonlySet<string | null> = new Set(['failure', 'timed_out', 'startup_failure']);
/** Finished without an answer: somebody has to run it again, or let it go on. */
const UNANSWERED: ReadonlySet<string | null> = new Set(['cancelled', 'action_required', 'stale']);

/** The checks on `sha`, each failed one with what it said. */
export async function readChecks(reads: RepoReads, outputs: CheckOutputs, sha: string): Promise<CheckSnapshot[]> {
  const results = await latestResults(reads, sha);
  return Promise.all(
    results.map(async (result) => {
      const { name, state, finishedAt } = result;
      const output = state !== 'failed' ? '' : 'run' in result ? await outputs.of(reads, result.run) : result.said;
      return { name, state, finishedAt, output };
    }),
  );
}

/** The names of the checks that do not pass on the head of `branch`. */
export async function notPassingOn(reads: RepoReads, branch: string): Promise<{ failing: string[]; unanswered: string[] }> {
  const results = await latestResults(reads, encodeURIComponent(`heads/${branch}`));
  const named = (state: Result['state']) => results.filter((r) => r.state === state).map((r) => r.name);
  return { failing: named('failed'), unanswered: named('unanswered') };
}

async function latestResults(reads: RepoReads, ref: string): Promise<Result[]> {
  const [runs, statuses] = await Promise.all([
    reads.all<RawCheckRun>('checks', `/commits/${ref}/check-runs`, 'check_runs'),
    reads.all<RawStatus>('statuses', `/commits/${ref}/status`, 'statuses'),
  ]);
  const latest = new Map<string, Result>();
  for (const result of [...(statuses ?? []).map(ofStatus), ...(runs ?? []).sort((a, b) => a.id - b.id).map(ofRun)]) {
    const known = latest.get(result.name);
    if (known === undefined || result.began >= known.began) latest.set(result.name, result);
  }
  return [...latest.values()];
}

function ofRun(run: RawCheckRun): Result {
  // One that has not started is newer than any that has.
  const began = run.started_at === null ? Infinity : Date.parse(run.started_at);
  return { name: run.name, state: stateOf(run), began, finishedAt: run.status === 'completed' && run.completed_at !== null ? Date.parse(run.completed_at) : null, run };
}

function stateOf({ status, conclusion }: RawCheckRun): Result['state'] {
  if (status !== 'completed') return 'running';
  if (FAILED.has(conclusion)) return 'failed';
  return UNANSWERED.has(conclusion) ? 'unanswered' : 'passed';
}

function ofStatus({ context, state: said, description, updated_at }: RawStatus): Result {
  const state = said === 'pending' ? 'running' : said === 'success' ? 'passed' : 'failed';
  const at = Date.parse(updated_at);
  return { name: context, state, began: at, finishedAt: state === 'running' ? null : at, said: description ?? '' };
}
