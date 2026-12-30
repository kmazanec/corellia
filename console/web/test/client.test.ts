import { describe, expect, it } from 'vitest';

import { accepted, json, Refusal, Unauthorized, worthRetrying } from '../src/api/client';

const answer = (status: number, body: string) => new Response(body, { status });

describe('json', () => {
  it('hands on the body of a success', async () => {
    expect(await json(answer(200, '{"orgs":[]}'))).toEqual({ orgs: [] });
  });

  it("throws the control plane's own sentence, and the status it came with", async () => {
    const refused = await json(answer(409, '{"error":"set a spend cap for the org first"}')).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(Refusal);
    expect(refused).toMatchObject({ status: 409, message: 'set a spend cap for the org first' });
  });

  it.each(['<html>bad gateway</html>', '{}', '{"error":{"code":1}}', 'null'])('gives the status when the answer %j has no sentence', async (body) => {
    await expect(json(answer(502, body))).rejects.toThrow('control plane answered 502');
  });

  it('takes an empty success', async () => {
    await expect(accepted(new Response(null, { status: 204 }))).resolves.toBeUndefined();
  });
});

describe('worthRetrying', () => {
  it('takes a reasoned refusal as the answer, but asks once more after "not now"', () => {
    expect(worthRetrying(0, new Refusal(404, 'no org 9'))).toBe(false);
    expect(worthRetrying(0, new Refusal(503, 'GitHub could not say'))).toBe(true);
    expect(worthRetrying(1, new Refusal(503, 'GitHub could not say'))).toBe(false);
  });

  it('never asks again without a sign-in, and keeps trying when nothing answers', () => {
    expect(worthRetrying(0, new Unauthorized('not signed in'))).toBe(false);
    expect([0, 1, 2, 3].map((n) => worthRetrying(n, new TypeError('fetch failed')))).toEqual([true, true, true, false]);
  });
});
