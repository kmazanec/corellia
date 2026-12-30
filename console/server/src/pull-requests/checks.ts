/**
 * What CI says of a commit: GitHub's check runs, and the commit statuses that
 * other CI reports.
 *
 * Several things may have a check of one name, and they are told apart by what ran
 * them. A job of GitHub Actions belongs to a workflow and the event that started
 * it; any other check run to the app that made it; a status to its context. Each
 * counts once, with its latest result, and none hides another.
 */

import type { CheckSnapshot } from '../factory.js';
import { aFewAtOnce } from './a-few-at-once.js';
import type { CheckOutputs } from './check-output.js';
import type { RepoReads } from './repo-reads.js';
import { readOwnRuns, type Branch, type OwnRuns } from './workflow-runs.js';

export interface RawCheckRun {
  id: number;
  head_sha: string;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  app: { slug?: string } | null;
  check_suite: { id: number } | null;
  output: { title: string | null; summary: string | null; text: string | null; annotations_count: number };
}
interface RawStatus {
  id: number;
  context: string;
  state: string;
  description: string | null;
  updated_at: string;
}

/** One result, what tells its check from the others, and what it came from. */
interface Result extends Pick<CheckSnapshot, 'name' | 'state' | 'startedAt' | 'finishedAt'> {
  /** The check, whatever event it was run for. */
  check: string;
  /** For a job of GitHub Actions: the event, where the check may also run for another. */
  event: string | null;
  /** What a person would call the thing that ran it. */
  source: string;
  from: { run: RawCheckRun } | { said: string };
}

const FAILED: ReadonlySet<string | null> = new Set(['failure', 'timed_out', 'startup_failure']);
/** Finished without an answer: somebody has to run it again, or let it go on. */
const UNANSWERED: ReadonlySet<string | null> = new Set(['cancelled', 'action_required', 'stale']);
const ACTIONS = 'github-actions';

/**
 * The checks on `sha`, the head of `branch`: each failed one with what it said, and
 * each that did not pass with how it ended on the head of `base`.
 */
export async function readChecks(reads: RepoReads, outputs: CheckOutputs, sha: string, branch: Branch, base: string): Promise<CheckSnapshot[]> {
  const results = await latestResults(reads, sha, branch);
  const isInDoubt = results.some((r) => r.state === 'failed' || r.state === 'unanswered');
  const onBase = isInDoubt ? await notPassingOn(reads, { ...branch, name: base }) : new Map<string, 'failed' | 'unanswered'>();
  return aFewAtOnce(results, async (result) => {
    const { check, event, state, startedAt, finishedAt, from } = result;
    const output = state !== 'failed' ? '' : 'run' in from ? await outputs.of(reads, from.run) : from.said;
    return { key: keyOf({ check, event }), name: nameAmong(results, result), state, onBase: onBase.get(check) ?? null, startedAt, finishedAt, output };
  });
}

/** How each check that does not pass on the head of `branch` ended there. The event does not matter: a base branch is pushed to, and no pull request is from it. */
async function notPassingOn(reads: RepoReads, branch: Branch): Promise<Map<string, 'failed' | 'unanswered'>> {
  const results = await latestResults(reads, encodeURIComponent(`heads/${branch.name}`), branch);
  const ended = (state: 'failed' | 'unanswered') => results.filter((r) => r.state === state).map((r) => [r.check, state] as const);
  return new Map([...ended('unanswered'), ...ended('failed')]);
}

const keyOf = ({ check, event }: Pick<Result, 'check' | 'event'>): string => (event === null ? check : `${check}@${event}`);

/** What to call a check among `all`: its name, and as much of what ran it as tells it from the others of that name. */
function nameAmong(all: readonly Result[], { name, check, event, source }: Result): string {
  const namesakes = all.filter((r) => r.name === name && keyOf(r) !== keyOf({ check, event }));
  if (namesakes.length === 0) return name;
  const called = `${source} / ${name}`;
  return event !== null && namesakes.some((r) => r.source === source) ? `${called} (${event})` : called;
}

async function latestResults(reads: RepoReads, ref: string, branch: Branch): Promise<Result[]> {
  const [runs, statuses] = await Promise.all([
    reads.all<RawCheckRun>('checks', `/commits/${ref}/check-runs`, 'check_runs'),
    reads.all<RawStatus>('statuses', `/commits/${ref}/status`, 'statuses'),
  ]);
  const jobs = (runs ?? []).filter((run) => run.app?.slug === ACTIONS);
  const others = (runs ?? []).filter((run) => run.app?.slug !== ACTIONS);
  const ownRuns = jobs.length === 0 ? null : await readOwnRuns(reads, jobs[0]!.head_sha, branch);
  // GitHub gives the latest status of each context, and the latest run of each name in one suite. An app may have several suites.
  return [...jobs.flatMap((job) => ofJob(job, ownRuns)), ...latestOfEach(others.map(ofApp)), ...(statuses ?? []).map(ofStatus)];
}

/** A job counts when its workflow's run does. Where the runs may not be read, they cannot be told apart, and every one counts. */
function ofJob(job: RawCheckRun, ownRuns: OwnRuns | null): Result[] {
  if (ownRuns === null) return [{ ...ofRun(job), check: `actions:${job.name}`, event: null, source: 'GitHub Actions' }];
  const run = ownRuns.get(job.check_suite?.id ?? 0);
  if (run === undefined) return [];
  const { workflow, event, name: source, createdAt } = run;
  const result = ofRun(job);
  return [{ ...result, startedAt: result.startedAt ?? createdAt, check: `actions:${workflow}:${job.name}`, event, source }];
}

function ofApp(run: RawCheckRun): Result & { from: { run: RawCheckRun } } {
  const app = run.app?.slug ?? 'unknown';
  return { ...ofRun(run), check: `app:${app}:${run.name}`, event: null, source: app };
}

function latestOfEach(results: (Result & { from: { run: RawCheckRun } })[]): Result[] {
  const latest = new Map<string, Result>();
  for (const result of results.sort((a, b) => a.from.run.id - b.from.run.id)) latest.set(result.check, result);
  return [...latest.values()];
}

function ofRun(run: RawCheckRun): Pick<Result, 'name' | 'state' | 'startedAt' | 'finishedAt'> & { from: { run: RawCheckRun } } {
  const { name, status, started_at, completed_at } = run;
  return {
    name,
    state: stateOf(run),
    startedAt: started_at === null ? null : Date.parse(started_at),
    finishedAt: status === 'completed' && completed_at !== null ? Date.parse(completed_at) : null,
    from: { run },
  };
}

function stateOf({ status, conclusion }: RawCheckRun): Result['state'] {
  if (status !== 'completed') return 'running';
  if (FAILED.has(conclusion)) return 'failed';
  return UNANSWERED.has(conclusion) ? 'unanswered' : 'passed';
}

function ofStatus({ context, state: said, description, updated_at }: RawStatus): Result {
  const state = said === 'pending' ? 'running' : said === 'success' ? 'passed' : 'failed';
  const at = Date.parse(updated_at);
  return { name: context, state, check: `status:${context}`, event: null, source: 'status', startedAt: at, finishedAt: state === 'running' ? null : at, from: { said: description ?? '' } };
}
