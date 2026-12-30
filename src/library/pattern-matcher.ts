/**
 * Matching text against a pattern a model wrote.
 *
 * Some patterns take exponential time on the wrong text, and a match cannot be
 * stopped from the thread it runs on: it would hold up every tree in the process,
 * their deadlines included. So matching happens in a worker thread, which is
 * ended when its time is up.
 */

import { Worker } from 'node:worker_threads';

/** Matching time for one call, over all its texts. A whole repo takes a small part of it. */
const TIME_LIMIT_MS = 5_000;

/** Which of these texts the pattern is found in, in the same order. */
export type Matches = (texts: readonly string[]) => Promise<boolean[]>;

/** The pattern ran out of time. The message tells the model what to write instead. */
export class PatternTooSlow extends Error {
  constructor(limitMs: number) {
    super(
      `the pattern was still matching after ${limitMs / 1000} s and was stopped. Use a simpler one: ` +
        'a plain substring, or a pattern with no repeat inside another repeat, such as (a+)+.',
    );
  }
}

const MATCH = `
const { parentPort, workerData } = require('node:worker_threads');
const pattern = new RegExp(workerData.source, workerData.flags);
parentPort.on('message', (texts) => parentPort.postMessage(texts.map((text) => pattern.test(text))));
`;

/**
 * Hand `use` a matcher for `pattern`, read as plain text when it is not a valid
 * expression. Throws {@link PatternTooSlow} from the call that runs out of time.
 */
export async function withPattern<T>(
  pattern: string,
  flags: 'i' | '',
  use: (matches: Matches) => Promise<T>,
  limitMs = TIME_LIMIT_MS,
): Promise<T> {
  const worker = new Worker(MATCH, { eval: true, workerData: { source: sourceOf(pattern), flags }, execArgv: [], env: {} });
  let waiting: { resolve: (found: boolean[]) => void; reject: (err: Error) => void } | undefined;
  worker.on('message', (found: boolean[]) => waiting?.resolve(found));
  worker.on('error', (err) => waiting?.reject(err));

  let leftMs = limitMs;
  const matches: Matches = async (texts) => {
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<boolean[]>((resolve, reject) => {
        waiting = { resolve, reject };
        timer = setTimeout(() => reject(new PatternTooSlow(limitMs)), leftMs);
        worker.postMessage(texts);
      });
    } finally {
      clearTimeout(timer);
      leftMs -= performance.now() - started;
    }
  };

  try {
    return await use(matches);
  } finally {
    await worker.terminate();
  }
}

function sourceOf(pattern: string): string {
  try {
    return new RegExp(pattern).source;
  } catch {
    return pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
}
