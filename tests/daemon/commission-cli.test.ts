/**
 * `corellia commission <slug>`: what each destination is sent, and that the
 * front-door token stays out of everything printed.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseCommissionArgs, runCommission, type CommissionDeps } from '../../src/daemon/commission-cli.js';
import type { CommissionInput } from '../../src/contract/brief.js';
import type { JobRecord } from '../../src/contract/jobs.js';
import { issueText, repoWithIssues } from '../listener/issue-fixture.js';

const TOKEN = 'front-door-token-value';

let repo: ReturnType<typeof repoWithIssues>;
let printed: string[];
const io = { log: (line: string) => printed.push(line), error: (line: string) => printed.push(line) };

beforeEach(() => {
  printed = [];
  repo = repoWithIssues({
    'add-widget': issueText(),
    unscoped: issueText({ frontmatter: { scope: undefined } }),
  });
});
afterEach(() => repo.remove());

const run = (argv: string, deps: CommissionDeps = {}, env: NodeJS.ProcessEnv = {}) =>
  runCommission(parseCommissionArgs(argv.split(' ').filter(Boolean)), io, { CORELLIA_REPO_ROOT: repo.root, FRONT_DOOR_TOKEN: TOKEN, ...env }, deps);

function answering(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe('corellia commission', () => {
  it('posts the issue form to the front door', async () => {
    const { calls, fetchImpl } = answering(202, { id: 'issue-add-widget-1' });

    const { code } = await run('add-widget --scope src/a/ --scope src/b/ --ceiling 5', { fetchImpl }, { FRONT_DOOR_PORT: '9001' });

    expect(code).toBe(0);
    expect(calls[0]!.url).toBe('http://127.0.0.1:9001/intents');
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      issue: 'add-widget',
      scope: ['src/a/', 'src/b/'],
      spendCeilingUsd: 5,
    });
    expect(printed).toEqual(['commissioned issue-add-widget-1']);
  });

  it("passes the front door's refusal on, and never the token", async () => {
    const { fetchImpl } = answering(422, { error: 'Missing: a scope' });
    const refused = await run('unscoped', { fetchImpl });
    const unreachable = await run('add-widget', {
      fetchImpl: (() => Promise.reject(new Error(`connect failed with ${TOKEN}`))) as unknown as typeof fetch,
    });

    expect([refused.code, unreachable.code]).toEqual([1, 1]);
    expect(printed[0]).toContain('Missing: a scope');
    expect(printed.join('\n')).not.toContain(TOKEN);
  });

  it('queues the whole commission, with its source, for the repo', async () => {
    const queued: { input: CommissionInput; repo: string }[] = [];
    const { code } = await run('add-widget --queue', {
      repoSlug: () => 'acme/widgets',
      enqueue: async (input, repoKey) => {
        queued.push({ input, repo: repoKey });
        return { ok: true, job: { id: input.id } as JobRecord };
      },
    });

    expect(code).toBe(0);
    expect(queued).toMatchObject([
      { repo: 'acme/widgets', input: { title: 'Add a "widget" tool', spec: { provenance: '// from docs/issues/add-widget.md' } } },
    ]);
  });

  it('refuses an unscoped issue before queueing anything', async () => {
    const { code } = await run('unscoped --queue', {
      enqueue: () => Promise.reject(new Error('must not be reached')),
    });
    expect(code).toBe(1);
    expect(printed[0]).toContain('Missing: a scope');
  });

  it('prints the commission without sending it', async () => {
    const { code } = await run('add-widget --print');
    expect(code).toBe(0);
    expect(JSON.parse(printed[0]!)).toMatchObject({ scope: ['src/widget/', 'tests/widget/'] });
  });

  it.each(['', 'one two', 'add-widget --bogus x', 'add-widget --scope'])('explains the usage of %j', async (argv) => {
    const { code } = await run(argv);
    expect(code).toBe(2);
    expect(printed[0]).toContain('usage: corellia commission');
  });
});
