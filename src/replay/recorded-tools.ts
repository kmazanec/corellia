/**
 * Tool calls played back from the log. The real broker still mediates each one, so
 * today's grant and scope rules run on the recorded call; only the tool behind the
 * broker is replaced, by one that succeeds or fails as it did in the recording.
 *
 * The log keeps a bounded summary of a call's arguments and none of its output. The
 * summary holds what the broker's rules read (the path, the slug), and each call
 * carries a key of its own so that two calls whose summaries happen to agree are
 * not taken for a repeat.
 */

import type { FactoryEvent } from '../contract/events.js';
import { GRANT_TOOL_MAP, type ToolCall, type ToolImpl } from '../contract/tool.js';
import type { Goal } from '../contract/goal.js';
import { REPORT_MEMORY_TOOL_DEF } from '../engine/leaf-testimony.js';
import type { RecordedInputs } from './recorded-inputs.js';

export type RecordedToolCall = Extract<FactoryEvent, { type: 'tool-call' }>;

const CALL_KEY = 'replayCall';

/** Refusals the broker decides by rule, which a replay must reach by the same rule. */
const BROKER_RULE = /^(unknown tool|unknown goal type|not granted: )|outside (the sandbox root|the goal's declared scope)$/;
const DUPLICATE_READ = /^Duplicate read/;

/** The batch of calls a recorded step made, read off the `tool-call` events that follow it. */
export function recordedToolCalls(after: FactoryEvent[], inputs: RecordedInputs): ToolCall[] {
  const end = after.findIndex((e) => e.type !== 'tool-call');
  const batch = (end === -1 ? after : after.slice(0, end)) as RecordedToolCall[];
  return batch.map((event) => ({ id: event.callId, name: event.tool, args: argsOf(event, inputs) }));
}

/** One playback implementation for every tool the broker knows. */
export function recordedTools(inputsFor: (goalId: string) => RecordedInputs): ToolImpl[] {
  return Object.keys(GRANT_TOOL_MAP).map((name) => ({
    def: { name, description: `Plays back a recorded ${name} call.`, parameters: { type: 'object' } },
    execute: async (goal: Goal, args: Record<string, unknown>) => {
      const recorded = inputsFor(goal.id).calls.get(String(args[CALL_KEY]));
      const failed = recorded?.outcome === 'refused' && !BROKER_RULE.test(recorded.reason ?? '');
      return failed
        ? { ok: false, output: recorded.reason ?? 'failed in the recording' }
        : { ok: true, output: 'The log does not hold tool output.' };
    },
  }));
}

function argsOf(event: RecordedToolCall, inputs: RecordedInputs): Record<string, unknown> {
  const repeated = DUPLICATE_READ.test(event.reason ?? '') ? repeatedArgs(event, inputs) : undefined;
  if (repeated !== undefined) return repeated;

  const key = String(inputs.calls.size);
  inputs.calls.set(key, event);
  return { ...event.args, ...unloggedArgs(event), [CALL_KEY]: key };
}

/** Stand-ins for arguments the engine itself judges and the log leaves out, chosen so that it judges them as it did. */
function unloggedArgs({ tool, outcome }: RecordedToolCall): Record<string, unknown> {
  // A note lands when it has text.
  if (tool === 'note' && outcome === 'ran') return { text: 'recorded note' };
  // A memory report is refused when any part of it is, such as a name that is no memory's.
  if (tool === REPORT_MEMORY_TOOL_DEF.name && outcome === 'refused') return { used: ['a part refused in the recording'] };
  return {};
}

/** The arguments of the latest earlier call this one repeats, key included. */
function repeatedArgs(event: RecordedToolCall, inputs: RecordedInputs): Record<string, unknown> | undefined {
  const earlier = [...inputs.calls].filter(([, call]) => sameSummary(call, event)).at(-1);
  return earlier === undefined ? undefined : { ...earlier[1].args, [CALL_KEY]: earlier[0] };
}

function sameSummary(a: RecordedToolCall, b: RecordedToolCall): boolean {
  return a.tool === b.tool && JSON.stringify(a.args ?? {}) === JSON.stringify(b.args ?? {});
}
