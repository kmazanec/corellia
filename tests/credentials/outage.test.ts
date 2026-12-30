import { describe, expect, it } from 'vitest';

import { GitHubApiError } from '../../src/credentials/github-app.js';
import { isOutage } from '../../src/credentials/outage.js';
import { CredentialRefusal } from '../../src/credentials/refusal.js';

const coded = (code: string, message = 'failed'): Error => Object.assign(new Error(message), { code });

describe('isOutage', () => {
  it.each<[string, unknown]>([
    ['GitHub failing', new GitHubApiError(502, 'mint', 'bad gateway')],
    ['GitHub limiting calls', new GitHubApiError(429, 'mint', 'slow down')],
    ['a fetch whose cause is the network', new TypeError('fetch failed', { cause: coded('ENOTFOUND') })],
    ['every address refusing', new AggregateError([coded('ECONNREFUSED'), coded('ECONNREFUSED')])],
    ['a call that timed out', Object.assign(new Error('aborted'), { name: 'TimeoutError' })],
    ['a database shutting down', coded('57P01')],
    ['a database out of connections', coded('53300')],
    ['a lost connection', new Error('Connection terminated unexpectedly')],
  ])('is %s', (_name, err) => expect(isOutage(err)).toBe(true));

  it.each<[string, unknown]>([
    ['GitHub saying no', new GitHubApiError(403, 'mint', 'Resource not accessible by integration')],
    ['a repo GitHub does not show', new GitHubApiError(404, 'mint', 'Not Found')],
    ['a refusal', new CredentialRefusal('no key')],
    ['a query that is wrong', coded('42P01')],
    ['a full local disk', coded('ENOSPC')],
    ['something thrown that is no error', 'ECONNREFUSED'],
  ])('is not %s', (_name, err) => expect(isOutage(err)).toBe(false));
});
