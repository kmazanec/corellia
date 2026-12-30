import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { removeRepo } from '../src/api/repos';
import { WhatRemovingDoes } from '../src/views/repo/RemoveRepo';

describe('removing a repo', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Remove `acme/widgets` against a control plane that gives this answer. */
  async function removeAgainst(answer: Response): Promise<{ sent: string[]; error: unknown }> {
    const sent: string[] = [];
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push(`${init.method} ${url}`);
      return answer;
    });
    return { sent, error: await removeRepo('acme/widgets').then(() => null, (err: unknown) => err) };
  }

  it('asks for exactly that repo to be removed, and shows why it was not', async () => {
    expect(await removeAgainst(new Response(null, { status: 204 }))).toEqual({ sent: ['DELETE /api/repos/acme/widgets'], error: null });
    const { error } = await removeAgainst(Response.json({ error: 'acme/widgets cannot be removed while a job is running on it.' }, { status: 409 }));
    expect(error).toMatchObject({ status: 409, message: 'acme/widgets cannot be removed while a job is running on it.' });
  });

  it('says first what is lost for good, what stands in the way, and what loses nothing', () => {
    const said = renderToStaticMarkup(<WhatRemovingDoes slug="acme/widgets" />);
    for (const part of [
      'its settings are deleted',
      'Jobs that are queued or waiting for an answer end',
      'cannot be removed while a job is running',
      'did not push to GitHub is deleted too, and cannot be brought back',
      'disable it instead',
    ]) {
      expect(said).toContain(part);
    }
  });
});
