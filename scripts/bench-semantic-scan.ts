/**
 * Measures what meaning-based search costs per query as a repo grows: the
 * in-process scan over the vectors, their memory, and reading and cutting up a
 * real worktree. The numbers behind the size limit stated in ADR-057.
 *
 *   npx tsx scripts/bench-semantic-scan.ts [worktree]
 */

import { randomBytes } from 'node:crypto';
import { readCorpus } from '../src/library/semantic-search/corpus.js';
import { ScanningVectorStore } from '../src/library/semantic-search/scanning-vector-store.js';

const DIMENSIONS = 1536;
const SIZES = [10_000, 50_000, 100_000, 200_000];
const RUNS = 7;

function randomVector(): Float32Array {
  return Float32Array.from({ length: DIMENSIONS }, () => Math.random() - 0.5);
}

async function millisecondsPerRun(task: () => Promise<unknown>): Promise<{ median: number; best: number }> {
  const taken: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const start = performance.now();
    await task();
    taken.push(performance.now() - start);
  }
  taken.sort((a, b) => a - b);
  return { median: taken[Math.floor(RUNS / 2)]!, best: taken[0]! };
}

const root = process.argv[2] ?? process.cwd();
const view = { root, includeUntracked: false };
const { chunks } = await readCorpus(view);
const reading = await millisecondsPerRun(() => readCorpus(view));
console.log(`read and cut ${chunks.length} regions: median ${reading.median.toFixed(0)} ms, best ${reading.best.toFixed(0)} ms`);

const store = new ScanningVectorStore({ load: async () => new Map(), append: async () => {} });
const keys: string[] = [];
const emptyMemory = process.memoryUsage().rss;
for (const size of SIZES) {
  while (keys.length < size) {
    const key = randomBytes(32).toString('hex');
    keys.push(key);
    await store.put(new Map([[key, randomVector()]]));
  }
  const scan = await millisecondsPerRun(() => store.nearest(randomVector(), keys, 18));
  const megabytes = (process.memoryUsage().rss - emptyMemory) / 2 ** 20;
  console.log(
    `scan ${size} x ${DIMENSIONS}: median ${scan.median.toFixed(0)} ms, best ${scan.best.toFixed(0)} ms, ${megabytes.toFixed(0)} MB`,
  );
}
