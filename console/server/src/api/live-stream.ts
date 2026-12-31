/**
 * One open stream of server-sent events: what every stream here does whatever it
 * carries. It runs its steps in rounds until the client goes away or a step
 * closes it, and sends a heartbeat so that proxies keep it open.
 *
 * A client reads at its own pace, and the server keeps nothing for one that is
 * behind: a message is made only once the last has been taken, from what the read
 * model holds anyway. A client that takes nothing at all for {@link STALL_MS} is
 * disconnected. It resumes where it was when it connects again.
 */

import type { HttpBindings } from '@hono/node-server';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';

const HEARTBEAT_MS = 15_000;
/** How long a client may take over one chunk. */
const STALL_MS = 30_000;
/** Small enough that a slow client which is still reading finishes one well within {@link STALL_MS}. */
const CHUNK_BYTES = 64 * 1024;
/** How long one step may go on before the others, such as the one that checks access, have their turn. */
const TURN_MS = 1_000;

/** One step of a stream's loop, told how long since the last round. `close` ends the stream. */
export type Step = (elapsedMs: number) => Promise<void | 'close'>;

export interface Live {
  /** Send one message. It settles when the client has room for another. */
  send(event: string, data: unknown, id?: number): Promise<void>;
  /** False once the client is gone. */
  readonly open: boolean;
}

export interface LiveOptions {
  /** Pause between rounds. */
  everyMs: number;
  stallMs?: number | undefined;
}

/**
 * Answer with a stream. `start` is called once, and gives the steps to run and
 * how to let go of what they hold.
 */
export function liveStream(c: Context, { everyMs, stallMs = STALL_MS }: LiveOptions, start: (live: Live) => { steps: Step[]; release: () => void }): Response {
  return streamSSE(c, async (stream) => {
    const giveUp = () => {
      stream.abort();
      // The socket is stuck behind bytes nobody reads, so it does not close by itself.
      (c.env as Partial<HttpBindings> | undefined)?.outgoing?.destroy();
    };
    const write = async (text: string) => {
      const bytes = Buffer.from(text);
      for (let at = 0; at < bytes.length && !stream.aborted; at += CHUNK_BYTES) {
        const stalled = setTimeout(giveUp, stallMs);
        await stream.write(bytes.subarray(at, at + CHUNK_BYTES));
        clearTimeout(stalled);
      }
    };
    const { steps, release } = start({
      send: (event, data, id) => write(`event: ${event}\n${id === undefined ? '' : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`),
      get open() {
        return !stream.aborted;
      },
    });
    stream.onAbort(release);
    const round = [...steps, every(HEARTBEAT_MS, () => write(': ping\n\n'))];
    try {
      let last = performance.now();
      while (!stream.aborted) {
        const now = performance.now();
        for (const step of round) {
          if ((await step(now - last)) === 'close') return;
        }
        last = now;
        await stream.sleep(everyMs);
      }
    } finally {
      release();
    }
  });
}

/** Run `step` once each time `everyMs` has passed. */
export function every(everyMs: number, step: () => Promise<void | 'close'>): Step {
  let since = 0;
  return async (elapsedMs) => {
    since += elapsedMs;
    if (since < everyMs) return;
    since = 0;
    return step();
  };
}

/** Call `next` again and again until it says it is done, the client is gone, or the step's turn is over. */
export async function whileItLasts(live: Live, next: () => Promise<void | 'done'>): Promise<void> {
  const until = performance.now() + TURN_MS;
  while (live.open && performance.now() < until) {
    if ((await next()) === 'done') return;
  }
}
