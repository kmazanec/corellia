import type { StepTranscript } from '../contract/brain.js';
import type { EventStore } from '../contract/events.js';
import type { Budget, Goal, Usage } from '../contract/goal.js';
import type { GoalTypeDef } from '../contract/goal-type.js';
import type { ToolBroker, ToolCall } from '../contract/tool.js';
import {
  readWithoutEmitSteer,
  shouldNudgeReadWithoutWrite,
  readWithoutWriteNudge,
} from './make-progress-nudge.js';
import type { ScopeGrounding } from './leaf-grounding.js';
import { REPORT_MEMORY_TOOL_DEF, type LeafTestimony } from './leaf-testimony.js';
import { addNote, type Scratchpad } from './scratchpad.js';
import {
  READ_ONLY_TOOL_NAMES,
  dupKey,
  releaseGuardForCallId,
  releaseReadsChangedByWrite,
  isReadCall,
  type ReadOutputCache,
} from './step-loop-guards.js';
import { summarizeToolArgs } from './tool-call-summary.js';

/** Tools that put file content in the worktree. */
const FILE_WRITING_TOOLS: ReadonlySet<string> = new Set(['write_file', 'edit_file', 'fetch_resource']);

export interface StepToolRoutingState {
  remainingToolCalls: number;
  toolCallsMade: number;
  exploreReadCalls: number;
  /** Read-class calls made so far (any goal) — drives the read-without-write nudge. */
  readCalls: number;
  /** File-writing calls that succeeded so far — drives the read-without-write nudge. */
  writeCalls: number;
  /** Whether the read-without-write nudge has already fired this attempt. */
  readWithoutWriteNudged: boolean;
  readWithoutEmitNudges: number;
}

export type StepToolRoutingResult =
  | { kind: 'routed'; state: StepToolRoutingState }
  | { kind: 'exhausted'; budget: Budget; transcript: StepTranscript };

export interface StepToolRoutingParams {
  goal: Goal;
  calls: ToolCall[];
  budget: Budget;
  transcript: StepTranscript;
  scratchpad: Scratchpad;
  /** Collects what the leaf says about memory; absent, `report_memory` is not offered. */
  testimony?: LeafTestimony | undefined;
  broker: ToolBroker;
  store: EventStore;
  now: () => number;
  enforceToolCallBudget: boolean;
  isExploreThenEmit: boolean;
  grounding: ScopeGrounding;
  typeDef: GoalTypeDef;
  seenCalls: Set<string>;
  callKeyByCallId: Map<string, string>;
  readOutputCache: ReadOutputCache;
  /** Charges the tree for a tool that paid a provider; the ceiling is checked after the next step. */
  debitUsage: (usage: Usage) => void;
  state: StepToolRoutingState;
}

export async function routeStepToolCalls(params: StepToolRoutingParams): Promise<StepToolRoutingResult> {
  const state = { ...params.state };
  params.transcript.push({
    role: 'assistant',
    content: '',
    toolCalls: params.calls,
  });

  for (const call of params.calls) {
    if (call.name === 'note') {
      await routeNoteToolCall(params, call);
      continue;
    }

    if (params.testimony !== undefined && call.name === REPORT_MEMORY_TOOL_DEF.name) {
      await routeTestimonyCall(params, call, params.testimony);
      continue;
    }

    if (params.enforceToolCallBudget && state.remainingToolCalls <= 0) {
      return {
        kind: 'exhausted',
        budget: { ...params.budget, toolCalls: state.remainingToolCalls },
        transcript: params.transcript,
      };
    }

    if (await refuseDuplicateRead(params, call)) {
      continue;
    }

    // The broker is the single logger for dispatched calls (it appends the
    // tool-call event with the true outcome). The router does not re-log here.
    const result = await params.broker.execute(params.goal, call);
    if (result.usage !== undefined) params.debitUsage(result.usage);
    state.remainingToolCalls--;
    state.toolCallsMade++;
    if (isReadCall(call.name)) {
      state.readCalls++;
      if (params.isExploreThenEmit) state.exploreReadCalls++;
      if (result.ok && READ_ONLY_TOOL_NAMES.has(call.name)) {
        params.readOutputCache.set(params.callKeyByCallId.get(call.id) ?? dupKey(call.name, call.args), result.output);
      }
      if (!result.ok) releaseGuardForCallId(params.seenCalls, params.callKeyByCallId, call.id);
    }
    const isWrite = FILE_WRITING_TOOLS.has(call.name);
    if (isWrite && result.ok) {
      state.writeCalls++;
      const writtenPath = typeof call.args['path'] === 'string' ? call.args['path'] : undefined;
      if (writtenPath !== undefined) {
        releaseReadsChangedByWrite(params.seenCalls, writtenPath, params.readOutputCache);
      }
    }

    params.transcript.push({
      role: 'tool',
      callId: call.id,
      content: result.output,
    });
  }

  if (
    shouldNudgeReadWithoutWrite({
      typeDef: params.typeDef,
      isExploreThenEmit: params.isExploreThenEmit,
      readCalls: state.readCalls,
      writeCalls: state.writeCalls,
      alreadyNudged: state.readWithoutWriteNudged,
    })
  ) {
    state.readWithoutWriteNudged = true;
    params.transcript.push({ role: 'context', content: readWithoutWriteNudge(state.readCalls) });
  }

  const emitSteer = readWithoutEmitSteer({
    isExploreThenEmit: params.isExploreThenEmit,
    exploreReadCalls: state.exploreReadCalls,
    nudgesSent: state.readWithoutEmitNudges,
    scope: params.goal.scope,
    greenfield: params.grounding.kind === 'greenfield',
  });
  if (emitSteer !== null) {
    state.readWithoutEmitNudges++;
    params.transcript.push({ role: 'context', content: emitSteer });
  }

  return { kind: 'routed', state };
}

async function routeNoteToolCall(params: StepToolRoutingParams, call: ToolCall): Promise<void> {
  const text = typeof call.args['text'] === 'string' ? call.args['text'] : '';
  const landed = addNote(params.scratchpad, text);
  const summary = summarizeToolArgs(call.args);
  await params.store.append({
    type: 'tool-call',
    at: params.now(),
    goalId: params.goal.id,
    tool: 'note',
    callId: call.id,
    outcome: landed ? 'ran' : 'refused',
    ...(landed ? {} : { reason: 'note: empty text ignored' }),
    ...(summary !== undefined ? { args: summary } : {}),
  });
  params.transcript.push({
    role: 'tool',
    callId: call.id,
    content: landed ? 'Noted.' : 'note: empty text ignored',
  });
}

/**
 * Record what the leaf says about memory. The lessons themselves reach the log
 * only on the report, after their checks, so the event carries no text of theirs.
 */
async function routeTestimonyCall(
  params: StepToolRoutingParams,
  call: ToolCall,
  testimony: LeafTestimony,
): Promise<void> {
  const { ok, reply } = testimony.record(call.args);
  await params.store.append({
    type: 'tool-call',
    at: params.now(),
    goalId: params.goal.id,
    tool: call.name,
    callId: call.id,
    outcome: ok ? 'ran' : 'refused',
    ...(ok ? {} : { reason: reply }),
  });
  params.transcript.push({ role: 'tool', callId: call.id, content: reply });
}

async function refuseDuplicateRead(params: StepToolRoutingParams, call: ToolCall): Promise<boolean> {
  if (!READ_ONLY_TOOL_NAMES.has(call.name)) {
    return false;
  }

  const key = dupKey(call.name, call.args);
  if (!params.seenCalls.has(key)) {
    params.seenCalls.add(key);
    params.callKeyByCallId.set(call.id, key);
    return false;
  }

  // The read was already executed this attempt. Rather than refuse and make the
  // model reason around a bare error, hand back the prior result's cached output
  // (prefixed) so the leaf proceeds. Re-costing those tokens is exactly what
  // scratchpad eviction already manages. A read that failed, was evicted, or may
  // have changed with a write released its guard and its cache together, so a
  // miss here means the first call never got an answer.
  const cached = params.readOutputCache.get(key);
  const content =
    cached !== undefined
      ? `[duplicate read — cached result of an identical ${call.name} call earlier this attempt]\n${cached}`
      : `Duplicate read (F-64): an identical call to ${call.name} with the same ` +
        `arguments was already executed this attempt. Use the earlier result ` +
        `already in the transcript instead of re-reading.`;
  const summary = summarizeToolArgs(call.args);
  await params.store.append({
    type: 'tool-call',
    at: params.now(),
    goalId: params.goal.id,
    tool: call.name,
    callId: call.id,
    outcome: 'refused',
    reason:
      cached !== undefined
        ? `Duplicate read (F-64): served cached result of an identical ${call.name} call earlier this attempt`
        : `Duplicate read (F-64): identical ${call.name} already executed this attempt (no cached result available)`,
    ...(summary !== undefined ? { args: summary } : {}),
  });
  params.transcript.push({
    role: 'tool',
    callId: call.id,
    content,
  });
  return true;
}
