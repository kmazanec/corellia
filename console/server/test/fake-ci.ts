/**
 * CI on the fake GitHub: check runs in their suites, the runs of GitHub Actions
 * workflows behind some of them, and the commit statuses of older CI. All of it is
 * filed under a commit, whichever branch, of whichever repo, it was run for.
 */

import type { RepoAnswer } from './fake-github-repos.js';

const LOG_HOST = 'logs.blobs.example';
const ACTIONS = 'github-actions';

export type CheckResult = 'success' | 'failure' | 'timed_out' | 'cancelled' | 'skipped' | 'action_required';
export type StatusState = 'pending' | 'success' | 'failure' | 'error';

export interface Annotation {
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: 'failure' | 'warning' | 'notice';
  title: string | null;
  message: string;
}
/** What a check says besides its conclusion, and what ran it. */
export interface CheckDetails {
  summary?: string;
  annotations?: Annotation[];
  /** Makes it a job of GitHub Actions, which alone have logs. */
  log?: string;
  /** The workflow it is a job of; `CI` for one with a log. */
  workflow?: string;
  event?: string;
  /** The app that ran it, for one that is no job of GitHub Actions. */
  app?: string;
  /** It is in a new suite, as when its workflow was started once more. */
  again?: true;
  /** The branch it was run for, where that is another than the one that is reported on. */
  from?: Branch;
}
export interface Branch {
  repoId: number;
  name: string;
}

interface Suite {
  id: number;
  /** What it is the suite of: the app, or the workflow, event, and branch. */
  of: string;
  app: string;
  /** Of GitHub Actions: what was run, when, and for which branch. */
  run: { workflow: string; event: string; from: Branch; createdAt: string } | null;
}
interface CheckRun {
  id: number;
  head_sha: string;
  name: string;
  status: 'in_progress' | 'completed';
  conclusion: CheckResult | null;
  started_at: string;
  completed_at: string | null;
  app: { slug: string };
  check_suite: { id: number };
  output: { title: string | null; summary: string | null; text: null; annotations_count: number };
}
interface Status {
  id: number;
  context: string;
  state: StatusState;
  description: string | null;
  created_at: string;
  updated_at: string;
}
interface Reported {
  suites: Suite[];
  runs: CheckRun[];
  statuses: Status[];
}

export class FakeCi {
  /** Tokens that were sent along to blob storage. Always empty unless a client is careless. */
  readonly leaked: string[] = [];
  readonly #time: () => string;
  /** The commit that a ref of a repo is; undefined for one it does not have. */
  readonly #commitAt: (slug: string, ref: string) => string | undefined;
  readonly #on = new Map<string, Reported>();
  readonly #annotations = new Map<number, Annotation[]>();
  readonly #logs = new Map<number, string>();
  readonly #workflows: string[] = [];
  #lastId = 6_000_000_000;

  constructor(deps: { time: () => string; commitAt: (slug: string, ref: string) => string | undefined }) {
    this.#time = deps.time;
    this.#commitAt = deps.commitAt;
  }

  /** A check run reports on `sha`, the head of `branch`, or is still running when `result` is null. Gives its id. */
  check(sha: string, branch: Branch, name: string, result: CheckResult | null, details: CheckDetails = {}): number {
    const { summary = null, annotations = [], log } = details;
    const id = ++this.#lastId;
    const at = this.#time();
    const suite = this.#suiteFor(sha, branch, details);
    this.#reported(sha).runs.push({
      id,
      head_sha: sha,
      name,
      status: result === null ? 'in_progress' : 'completed',
      conclusion: result,
      started_at: at,
      completed_at: result === null ? null : at,
      app: { slug: suite.app },
      check_suite: { id: suite.id },
      output: { title: null, summary, text: null, annotations_count: annotations.length },
    });
    this.#annotations.set(id, annotations);
    if (log !== undefined) this.#logs.set(id, log);
    return id;
  }

  status(sha: string, context: string, state: StatusState, description: string | null = null): void {
    const { statuses } = this.#reported(sha);
    const before = statuses.findIndex((s) => s.context === context);
    if (before !== -1) statuses.splice(before, 1);
    statuses.push({ id: ++this.#lastId, context, state, description, created_at: this.#time(), updated_at: this.#time() });
  }

  /** Nothing has reported on `sha`. */
  clear(sha: string): void {
    this.#on.delete(sha);
  }

  /** The answer to a call about checks, or null when it is about something else. */
  answer(slug: string, path: string, query: URLSearchParams): RepoAnswer | null {
    const found = (needs: RepoAnswer['needs'], what: unknown, more: Partial<RepoAnswer> = {}): RepoAnswer =>
      what === undefined ? { repo: slug, needs, body: { message: 'Not Found' }, status: 404 } : { repo: slug, needs, body: what, status: 200, ...more };
    const asked = /^\/commits\/([^/]+)\/(check-runs|status)$/.exec(path);
    if (asked) {
      const sha = this.#commitAt(slug, decodeURIComponent(asked[1]!));
      const { runs, statuses } = sha === undefined ? { runs: undefined, statuses: undefined } : this.#reported(sha);
      if (asked[2] === 'status') return found('statuses', statuses, { paged: true, member: 'statuses' });
      return found('checks', runs && latestInEachSuite(runs), { paged: true, member: 'check_runs' });
    }
    if (path === '/actions/runs') return found('actions', this.#workflowRuns(query.get('head_sha')!), { paged: true, member: 'workflow_runs' });
    const annotated = /^\/check-runs\/(\d+)\/annotations$/.exec(path);
    if (annotated) return found('checks', this.#annotations.get(Number(annotated[1])));
    const logged = /^\/actions\/jobs\/(\d+)\/logs$/.exec(path);
    if (logged) return found('actions', this.#logs.has(Number(logged[1])) ? '' : undefined, { status: 302, location: `https://${LOG_HOST}/${logged[1]}?sig=signed` });
    return null;
  }

  /** The log behind a signed address, or null for any other address. */
  download(url: URL, headers: Headers): Response | null {
    if (url.host !== LOG_HOST) return null;
    const token = headers.get('authorization');
    if (token !== null) this.leaked.push(token);
    return new Response(this.#logs.get(Number(url.pathname.slice(1))));
  }

  #suiteFor(sha: string, branch: Branch, { log, workflow = log === undefined ? undefined : 'CI', event = 'pull_request', app = 'some-ci', again, from = branch }: CheckDetails): Suite {
    const { suites } = this.#reported(sha);
    const of = workflow === undefined ? app : [workflow, event, from.repoId, from.name].join();
    const known = suites.filter((s) => s.of === of).at(-1);
    if (known !== undefined && !again) return known;
    const run = workflow === undefined ? null : { workflow, event, from, createdAt: this.#time() };
    const suite = { id: ++this.#lastId, of, app: run === null ? app : ACTIONS, run };
    suites.push(suite);
    return suite;
  }

  #workflowRuns(sha: string): unknown[] {
    return this.#reported(sha).suites.flatMap(({ id, run }) => {
      if (run === null) return [];
      if (!this.#workflows.includes(run.workflow)) this.#workflows.push(run.workflow);
      const { workflow, event, from, createdAt } = run;
      return [
        {
          id: id + 1_000_000_000,
          name: workflow,
          path: `.github/workflows/${workflow.toLowerCase()}.yml`,
          workflow_id: 900 + this.#workflows.indexOf(workflow),
          event,
          check_suite_id: id,
          head_sha: sha,
          head_branch: from.name,
          head_repository: { id: from.repoId },
          created_at: createdAt,
        },
      ];
    });
  }

  #reported(sha: string): Reported {
    const known = this.#on.get(sha) ?? { suites: [], runs: [], statuses: [] };
    this.#on.set(sha, known);
    return known;
  }
}

/** As GitHub lists check runs unless asked for all: in one suite, a run hides those of its name before it. */
function latestInEachSuite(runs: readonly CheckRun[]): CheckRun[] {
  return [...new Map(runs.map((r) => [`${r.check_suite.id}:${r.name}`, r])).values()];
}
