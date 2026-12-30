/**
 * The exporter both trace adapters share: what leaves when, and what a failing or
 * hanging backend is allowed to cost. Deterministic — fetch and timer injected.
 */

import { describe, expect, it } from 'vitest';
import { BatchExporter, type ExportControls, type FetchLike } from '../../src/eventlog/batch-exporter.js';

const settle = () => new Promise<void>((resolve) => { setImmediate(resolve); });

function exporter(controls: ExportControls) {
  const errors: string[] = [];
  const built = new BatchExporter<string>(
    {
      name: 'test-sink', unit: 'items', url: 'https://backend.example/ingest', headers: { authorization: 'Bearer sesame' },
      secrets: ['Bearer sesame', ''], body: (items) => ({ items }),
    },
    { timer: { set: () => {}, clear: () => {} }, onError: (m) => errors.push(m), ...controls },
  );
  return { exporter: built, errors };
}

describe('BatchExporter', () => {
  it('sends one request at a time, each carrying everything that waited', async () => {
    const bodies: string[] = [];
    const releases: (() => void)[] = [];
    const slow: FetchLike = (_url, init) => {
      bodies.push(init.body);
      return new Promise((resolve) => { releases.push(() => resolve({ ok: true, status: 200 })); });
    };
    const { exporter: it_ } = exporter({ fetch: slow, batchSize: 1 });
    for (const item of ['a', 'b', 'c']) it_.add(item);
    expect(bodies).toEqual(['{"items":["a"]}']);
    releases[0]!();
    await settle();
    expect(bodies).toEqual(['{"items":["a"]}', '{"items":["b","c"]}']);
  });

  it('flush waits for the request on the wire as well as for what is buffered', async () => {
    const delivered: string[] = [];
    const slow: FetchLike = async (_url, init) => {
      await settle();
      delivered.push(...(JSON.parse(init.body) as { items: string[] }).items);
      return { ok: true, status: 200 };
    };
    const { exporter: it_ } = exporter({ fetch: slow, batchSize: 2 });
    for (const item of ['a', 'b', 'c']) it_.add(item); // a+b on the wire, c buffered.
    await it_.flush();
    expect(delivered).toEqual(['a', 'b', 'c']);
  });

  it('abandons a request whose backend never answers, so a flush cannot hang', async () => {
    const hanging: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('timed out')));
      });
    const { exporter: it_, errors } = exporter({ fetch: hanging, timeoutMs: 20 });
    it_.add('a');
    await it_.flush();
    expect(errors).toEqual(['[test-sink] export failed (dropped 1 items): timed out']);
  });

  it('logs once per burst of failures, and again after a success', async () => {
    const outcomes = [500, 500, 200, 503];
    const flaky: FetchLike = async () => {
      const status = outcomes.shift()!;
      return { ok: status === 200, status };
    };
    const { exporter: it_, errors } = exporter({ fetch: flaky });
    for (const item of ['a', 'b', 'c', 'd']) {
      it_.add(item);
      await it_.flush();
    }
    expect(errors.map((e) => /HTTP (\d+)/.exec(e)![1])).toEqual(['500', '503']);
  });

  it('removes credentials from what it logs', async () => {
    const quoting: FetchLike = () => Promise.reject(new Error('rejected header "Bearer sesame"'));
    const { exporter: it_, errors } = exporter({ fetch: quoting });
    it_.add('a');
    await it_.flush();
    expect(errors[0]).toContain('rejected header "[redacted]"');
  });
});
