/**
 * The server a capture reads from, run by a declared start script for as long as
 * the capture takes (ADR-042).
 *
 * What answers on the port has to be that server. One left running from before a
 * change, or another job's, would have the work judged on code it does not hold.
 * So nothing is captured on a port that already answers, captures that share a
 * port take turns, and a server is stopped before its capture is over.
 */

import { connect } from 'node:net';

import type { ScriptResult } from '../contract/tool.js';
import type { ScriptRunner } from './script-runner.js';

const POLL_INTERVAL_MS = 250;

/** The last capture to have asked for each port, settled when it is over. */
const turns = new Map<number, Promise<unknown>>();

/** Run `capture` alone on `port`, or refuse with why nothing can be captured there. */
export async function onFreePort<T>(port: number, capture: () => Promise<T>, refuse: (why: string) => T): Promise<T> {
  const turn = (turns.get(port) ?? Promise.resolve()).then(async () => {
    if (!(await answers(port))) return capture();
    return refuse(
      `127.0.0.1:${port} already answers before the server of this capture is started, so what it says is not ` +
        `this code's: a server left running, or another job's, has the port. Nothing was captured.`,
    );
  });
  const over = turn.catch(() => {});
  turns.set(port, over);
  try {
    return await turn;
  } finally {
    if (turns.get(port) === over) turns.delete(port);
  }
}

export interface DeclaredServer {
  /** Null once the port answers, else why it will not. */
  ready(): Promise<string | null>;
  /** Stop the server, and wait until it has ended. */
  stop(): Promise<void>;
}

/** Start the server of `startScript`, which stays in the foreground while it serves, until `deadline` at the latest. */
export function startDeclaredServer(scripts: ScriptRunner, startScript: string, port: number, deadline: number): DeclaredServer {
  const timeLimitMs = Math.max(1, deadline - Date.now());
  const stopping = new AbortController();
  const run = scripts.run(startScript, undefined, timeLimitMs, stopping.signal);
  const failure = new Promise<string>((resolve) => {
    run.then((result) => {
      if (!result.ok && !result.timedOut) resolve(`start script "${startScript}" failed (${endOf(result)}): ${result.output}`);
    }, (err: unknown) => resolve(`start script "${startScript}" could not be run: ${String(err)}`));
  });
  return {
    ready: () =>
      Promise.race([
        failure,
        untilAnswers(port, deadline).then((up) => (up ? null : `server did not become ready on 127.0.0.1:${port} before the capture's time was up`)),
      ]),
    async stop() {
      stopping.abort();
      await run.catch(() => {});
    },
  };
}

const endOf = ({ exitStatus }: ScriptResult): string => (exitStatus === null ? 'error' : `exit ${exitStatus}`);

async function untilAnswers(port: number, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    if (await answers(port)) return true;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  return false;
}

/** Whether something accepts connections on the loopback port. */
function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
    socket.setTimeout(POLL_INTERVAL_MS, () => {
      socket.destroy();
      resolve(false);
    });
  });
}
