/**
 * The front door's issue form over real HTTP: the slug becomes the root goal,
 * and nothing is commissioned when it cannot.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CommissionInput } from '../../src/contract/brief.js';
import { FrontDoorServer } from '../../src/daemon/http-server.js';
import type { Listener } from '../../src/listener/listener.js';
import { issueText, repoWithIssues } from '../listener/issue-fixture.js';

const TOKEN = 'issue-form-token';

let repo: ReturnType<typeof repoWithIssues>;
let commissioned: CommissionInput[];
let server: FrontDoorServer;

async function serve(repoRoot?: string): Promise<void> {
  const listener = {
    commission: async (input: CommissionInput) => void commissioned.push(input),
  } as unknown as Listener;
  server = new FrontDoorServer({ listener, token: TOKEN, ...(repoRoot !== undefined ? { repoRoot } : {}) });
  await server.listen(0, '127.0.0.1');
}

beforeEach(() => {
  commissioned = [];
  repo = repoWithIssues({ 'add-widget': issueText(), unscoped: issueText({ frontmatter: { scope: undefined } }) });
});
afterEach(async () => {
  await server.close();
  repo.remove();
});

async function post(body: unknown, token = TOKEN): Promise<{ status: number; body: Record<string, string> }> {
  const response = await fetch(`http://127.0.0.1:${server.port}/intents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, connection: 'close' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, string> };
}

describe('POST /intents with an issue', () => {
  it('commissions the issue and answers with the new intent id', async () => {
    await serve(repo.root);
    const { status, body } = await post({ issue: 'add-widget', spendCeilingUsd: 3 });

    expect(status).toBe(202);
    expect(body['id']).toMatch(/^issue-add-widget-/);
    expect(commissioned).toMatchObject([{ id: body['id'], title: 'Add a "widget" tool', spendCeilingUsd: 3 }]);
  });

  it.each([
    [{ issue: 'unscoped' }, 'Missing: a scope'],
    [{ issue: '../../etc/passwd' }, 'an issue slug is'],
    [{ issue: 7 }, '"issue" must be the slug'],
    [{ issue: 'add-widget', scope: 'src/' }, '"scope" must be a string[]'],
    [{ issue: 'add-widget', spendCeilingUsd: null }, '"spendCeilingUsd" must be a positive number'],
    [{ issue: 'add-widget', intent: 'yolo' }, '"intent" must be one of'],
  ])('answers 422 to %j and commissions nothing', async (form, message) => {
    await serve(repo.root);
    const { status, body } = await post(form);

    expect(status).toBe(422);
    expect(body['error']).toContain(message);
    expect(commissioned).toEqual([]);
  });

  it('refuses when it serves no repository', async () => {
    await serve();
    expect((await post({ issue: 'add-widget' })).status).toBe(422);
  });

  it('asks for the token before reading any issue', async () => {
    await serve(repo.root);
    expect((await post({ issue: 'add-widget' }, 'wrong')).status).toBe(401);
    expect(commissioned).toEqual([]);
  });
});
