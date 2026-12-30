import type { z } from '@hono/zod-openapi';
import { expect, it } from 'vitest';

import { createApp } from '../src/api/app.js';
import type { PullRequest, RevisionInFull } from '../src/api/pull-request-schemas.js';
import { withArtifacts } from '../src/dev/sample-artifacts.js';
import { withReview } from '../src/dev/sample-pull-request.js';
import { MemoryEventSource } from '../src/events/event-source.js';
import { sampleRun } from '../src/factory.js';
import { ReadModel } from '../src/read-model/read-model.js';

const run = (outcome: 'done' | 'failed') => withArtifacts(sampleRun({ jobId: 'job-1', title: 'Add a widget', startAt: 1_000, outcome }));

it('takes a sample pull request from its review to ready, and shows it from a log alone', async () => {
  const model = new ReadModel(new MemoryEventSource(withReview(run('done'))));
  await model.sync();
  const app = createApp({ model, token: 't' });
  const headers = { authorization: 'Bearer t' };
  const get = async <T>(path: string) => (await app.request(`/api${path}`, { headers })).json() as Promise<T>;

  const { pullRequests } = await get<{ pullRequests: z.infer<typeof PullRequest>[] }>('/pull-requests');
  expect(pullRequests).toMatchObject([{ repo: 'acme/widgets', number: 42, standing: { is: 'ready' }, revisions: [{ round: 1, status: 'done' }] }]);
  const { revision } = await get<{ revision: z.infer<typeof RevisionInFull> }>(`/jobs/${pullRequests[0]!.revisions[0]!.jobId}/pull-requests`);
  expect(revision.items.map((i) => [i.kind, i.outcome])).toEqual([
    ['comment', 'done'],
    ['comment', 'answered'],
    ['check', 'done'],
  ]);
  expect(revision.items[1]!.text).toBe('Does a key start with a full bucket after a restart?\n\nI could not find a test that says so.');
  // Without a database there is nowhere to write a direction.
  expect((await app.request('/api/jobs/job-1/pull-requests/42/stop', { method: 'POST', headers })).status).toBe(503);
});

it('leaves a run that opened none as it is', () => {
  expect(withReview(run('failed'))).toEqual(run('failed'));
});
