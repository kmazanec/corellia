/**
 * Stopping a tree whose job may be taken away while it runs (ADR-051).
 *
 * A queue gives a job to another worker when this one has been silent too long.
 * Two runs of one job spend twice and compete to deliver, so everything a tree
 * starts asks here first, and what it has running ends when the answer is no.
 */

import type { CheckContext } from '../contract/goal-type.js';
import type { ToolBroker } from '../contract/tool.js';
import type { ScriptRunner } from '../library/script-runner.js';

export interface RunHold {
  /** Why the run may start nothing more, or null while it may go on. */
  refusal(): Promise<string | null>;
  /** Aborted once the run may not go on. */
  readonly signal: AbortSignal;
}

/** `act`, which throws instead of starting once the run may not go on. */
function held<A extends unknown[], R>(hold: RunHold, act: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args) => {
    const refusal = await hold.refusal();
    if (refusal !== null) throw new Error(refusal);
    return act(...args);
  };
}

/** A broker that runs a tool only while the run may go on. */
export function heldBroker(broker: ToolBroker, hold: RunHold | undefined): ToolBroker {
  if (hold === undefined) return broker;
  return { ...toolsOf(broker), execute: held(hold, (goal, call) => broker.execute(goal, call)) };
}

/** A broker that runs nothing more once the tree itself has found that it cannot finish. */
export function endingBroker(broker: ToolBroker, ended: () => Error | null): ToolBroker {
  return {
    ...toolsOf(broker),
    async execute(goal, call) {
      const reason = ended();
      if (reason !== null) throw reason;
      return broker.execute(goal, call);
    },
  };
}

const toolsOf = (broker: ToolBroker): Pick<ToolBroker, 'defs'> => (broker.defs === undefined ? {} : { defs: () => broker.defs!() });

/** Checks that run their scripts and captures only while the run may go on. */
export function heldChecks(checks: CheckContext, hold: RunHold | undefined): CheckContext {
  if (hold === undefined) return checks;
  const { runScript, runScriptAtBase, runCapture } = checks;
  return {
    ...checks,
    ...(runScript !== undefined ? { runScript: held(hold, runScript) } : {}),
    ...(runScriptAtBase !== undefined ? { runScriptAtBase: held(hold, runScriptAtBase) } : {}),
    ...(runCapture !== undefined ? { runCapture: held(hold, runCapture) } : {}),
  };
}

/** A script runner whose running scripts are ended when the run may not go on. */
export function endedWith(hold: RunHold | undefined, scripts: ScriptRunner): ScriptRunner {
  if (hold === undefined) return scripts;
  return {
    run: (name, target, timeLimitMs, signal) =>
      scripts.run(name, target, timeLimitMs, signal === undefined ? hold.signal : AbortSignal.any([hold.signal, signal])),
  };
}
