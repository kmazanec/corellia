/**
 * `corellia commission <slug>` — hand the factory an issue from its backlog.
 *
 * By default the slug goes to a running daemon, which reads the issue in the
 * repo it serves. `--queue` reads it here instead and puts the whole commission
 * on the Postgres job queue for a worker; `--print` shows that commission and
 * sends nothing.
 *
 * This module owns the command's behavior; scripts/corellia.ts only hands it
 * argv. The front-door token is read from the environment and goes nowhere but
 * the Authorization header.
 */

import { basename, resolve } from 'node:path';

import type { CommissionInput } from '../contract/brief.js';
import type { JobCommandResult } from '../contract/jobs.js';
import type { LogsConsole } from '../eventlog/logs-cli.js';
import { commissionIssueForm } from './issue-intake.js';

const USAGE =
  'usage: corellia commission <issue-slug> [--scope <path>]... [--ceiling <usd>] [--intent <intent>] ' +
  '[--queue [--repo <key>] | --print]';

export interface CommissionArgs {
  /** The body the front door's issue form takes, so both destinations validate alike. */
  form: Record<string, unknown>;
  destination: 'front-door' | 'queue' | 'print';
  /** The queue's repo key; defaults to the repo's GitHub slug, else its directory name. */
  repo: string | undefined;
}

export interface CommissionDeps {
  fetchImpl?: typeof fetch;
  /** Put a commission on the job queue. Absent when no database is configured. */
  enqueue?: (input: CommissionInput, repo: string) => Promise<JobCommandResult>;
  repoSlug?: (repoRoot: string) => string | null;
}

/** Parse argv after the subcommand, or return a message saying what is wrong with it. */
export function parseCommissionArgs(argv: readonly string[]): CommissionArgs | string {
  const positional: string[] = [];
  const scope: string[] = [];
  const form: Record<string, unknown> = {};
  let destination: CommissionArgs['destination'] = 'front-door';
  let repo: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('-')) {
      positional.push(arg);
      continue;
    }
    if (arg === '--queue' || arg === '--print') {
      destination = arg === '--queue' ? 'queue' : 'print';
      continue;
    }
    const value = argv[++i];
    if (value === undefined) return `${arg} needs a value\n${USAGE}`;
    if (arg === '--scope') scope.push(value);
    else if (arg === '--ceiling') form['spendCeilingUsd'] = Number(value);
    else if (arg === '--intent') form['intent'] = value;
    else if (arg === '--repo') repo = value;
    else return `unknown option ${arg}\n${USAGE}`;
  }

  if (positional.length !== 1) return USAGE;
  form['issue'] = positional[0];
  if (scope.length > 0) form['scope'] = scope;
  return { form, destination, repo };
}

export async function runCommission(
  args: CommissionArgs | string,
  io: LogsConsole,
  env: NodeJS.ProcessEnv,
  deps: CommissionDeps = {},
): Promise<{ code: number }> {
  if (typeof args === 'string') return fail(io, args, 2);
  if (args.destination === 'front-door') return postToFrontDoor(args.form, io, env, deps.fetchImpl ?? fetch);

  const repoRoot = resolve(env['CORELLIA_REPO_ROOT'] ?? process.cwd());
  const commissioned = await commissionIssueForm(args.form, repoRoot);
  if (!commissioned.ok) return fail(io, commissioned.message);
  if (args.destination === 'print') {
    io.log(JSON.stringify(commissioned.input, null, 2));
    return { code: 0 };
  }

  if (deps.enqueue === undefined) return fail(io, '--queue needs DATABASE_URL, the Postgres the workers claim from');
  const repo = args.repo ?? deps.repoSlug?.(repoRoot) ?? basename(repoRoot);
  const queued = await deps.enqueue(commissioned.input, repo);
  if (!queued.ok) return fail(io, queued.message);
  io.log(`queued ${queued.job.id} for ${repo}`);
  return { code: 0 };
}

async function postToFrontDoor(
  form: CommissionArgs['form'],
  io: LogsConsole,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
): Promise<{ code: number }> {
  const token = env['FRONT_DOOR_TOKEN'];
  if (!token) return fail(io, 'FRONT_DOOR_TOKEN is not set, so the front door would refuse this');
  const base = env['CORELLIA_FRONT_DOOR_URL'] ?? `http://127.0.0.1:${env['FRONT_DOOR_PORT'] ?? '8080'}`;

  let response: Response;
  try {
    response = await fetchImpl(`${base.replace(/\/+$/, '')}/intents`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(form),
    });
  } catch {
    return fail(io, 'no front door answered; CORELLIA_FRONT_DOOR_URL (or FRONT_DOOR_PORT) says where it is');
  }

  const answer = (await response.json().catch(() => ({}))) as { id?: unknown; error?: unknown };
  if (!response.ok) return fail(io, String(answer.error ?? `the front door answered ${response.status}`));
  io.log(`commissioned ${String(answer.id)}`);
  return { code: 0 };
}

function fail(io: LogsConsole, message: string, code = 1): { code: number } {
  io.error(`corellia commission: ${message}`);
  return { code };
}
