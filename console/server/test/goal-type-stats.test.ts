import { describe, expect, it } from 'vitest';

import { createApp } from '../src/api/app.js';
import { MemoryEventSource } from '../src/events/event-source.js';
import { sampleRun } from '../src/factory.js';
import { ReadModel } from '../src/read-model/read-model.js';

const headers = { authorization: 'Bearer t' };
const DAY = 24 * 60 * 60_000;
const NOW = 100 * DAY;

interface Stats {
  window: string;
  jobs: number;
  types: { goalType: string; runs: number; finished: number; firstTry: number; costUsd: number }[];
}

describe('GET /stats/goal-types', () => {
  const setup = async () => {
    const source = new MemoryEventSource([
      ...sampleRun({ jobId: 'old', title: 'Old', startAt: NOW - 20 * DAY }),
      ...sampleRun({ jobId: 'new', title: 'New', startAt: NOW - DAY / 2, outcome: 'failed' }),
    ]);
    const model = new ReadModel(source);
    await model.sync();
    const app = createApp({ model, token: 't', now: () => NOW });
    const stats = async (query = '') => (await (await app.request(`/api/stats/goal-types${query}`, { headers })).json()) as Stats;
    return { app, source, model, stats };
  };

  it('counts the runs that started in the window', async () => {
    const { stats } = await setup();
    expect(await stats()).toMatchObject({ window: '30d', jobs: 2, types: [{ goalType: 'implement', runs: 6, finished: 6, firstTry: 5 }, { goalType: 'feature', runs: 2 }] });
    expect(await stats('?window=24h')).toMatchObject({ jobs: 1, types: [{ goalType: 'implement', runs: 3, finished: 3, firstTry: 2 }, { goalType: 'feature', runs: 1, firstTry: 0 }] });
    expect((await stats('?window=24h')).types[0]!.costUsd).toBeCloseTo(3 * (0.008 + 0.031 + 0.044), 6);
  });

  it('follows the log as it grows', async () => {
    const { stats, source, model } = await setup();
    await stats();
    for (const e of sampleRun({ jobId: 'newer', title: 'Newer', startAt: NOW - 1_000 })) source.push(e);
    await model.sync();
    expect(await stats('?window=24h')).toMatchObject({ jobs: 2, types: [{ runs: 6 }, { runs: 2 }] });
  });

  it('refuses a window it does not know', async () => {
    const { app } = await setup();
    expect((await app.request('/api/stats/goal-types?window=forever', { headers })).status).toBe(400);
  });
});
