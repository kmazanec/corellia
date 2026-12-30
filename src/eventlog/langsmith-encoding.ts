/**
 * LangSmith run encoding: how a neutral {@link TraceGoal} or {@link TraceStep}
 * looks as a run on LangSmith's batch ingestion API (`POST /runs/batch`, whose
 * body holds `post` and `patch` arrays of run objects).
 *
 * This is the *format* half of the adapter: no I/O, no buffering. The shapes
 * follow LangSmith's published run schema:
 * - `dotted_order` places a run in its trace. It is the parent's dotted order
 *   plus `<start time>Z<run id>`, and `trace_id` is the root run's id.
 * - Ties between runs that start in the same millisecond are broken by the
 *   microsecond digits, which here carry the run's position under its parent.
 * - Token counts and cost travel as `usage_metadata` in the run's metadata, on
 *   `llm` runs only. LangSmith sums them up the trace, so a goal run repeating
 *   its steps' usage would count it twice.
 */

import { createHash } from 'node:crypto';
import type { Usage } from '../contract/goal.js';
import type { TraceFields, TraceGoal, TraceStep, TraceValue } from './trace-projection.js';

type Plain = Record<string, string | number | boolean>;

export interface LangSmithRun {
  id: string;
  trace_id: string;
  dotted_order: string;
  parent_run_id?: string;
  /** The LangSmith project; without one, runs land in the workspace's default project. */
  session_name?: string;
  name: string;
  run_type: 'chain' | 'llm' | 'tool';
  start_time: string;
  end_time?: string;
  inputs: Plain;
  outputs?: Record<string, unknown>;
  error?: string;
  events?: ({ name: string; time: string } & Plain)[];
  extra: { metadata: Record<string, unknown> };
}

/** Where a run sits in its trace. */
interface Placement {
  id: string;
  traceId: string;
  dottedOrder: string;
  startTime: string;
}

/** The run of a goal that has opened. A `chain`: it composes its steps and its child goals. */
export function openedGoalRun(goal: TraceGoal, project?: string): LangSmithRun {
  return {
    ...runIdentity(placeGoal(goal), goal.parent === undefined ? undefined : placeGoal(goal.parent)),
    ...(project !== undefined ? { session_name: project } : {}),
    name: goal.title,
    run_type: 'chain',
    inputs: { goalId: goal.goalId, goalType: goal.goalType, title: goal.title },
    extra: {
      metadata: {
        'corellia.goal.id': goal.goalId,
        'corellia.goal.type': goal.goalType,
        'corellia.root.id': goal.rootId,
      },
    },
  };
}

/** The same run once the goal has closed: its end, its outcome, and the engine's own timeline. */
export function closedGoalRun(goal: TraceGoal, project?: string): LangSmithRun {
  const run = openedGoalRun(goal, project);
  return {
    ...run,
    end_time: isoMicros(goal.lastAt, goal.position),
    outputs: {
      ...(goal.outcome !== undefined ? { outcome: goal.outcome } : {}),
      ...(goal.resolution !== undefined ? { resolution: goal.resolution } : {}),
    },
    ...(goal.error !== undefined ? { error: goal.error } : {}),
    events: goal.steps
      .filter((step) => step.kind === 'event')
      .map((step) => ({ ...plain(step.fields), name: step.name, time: isoMicros(step.at, 0) })),
    extra: {
      metadata: { ...run.extra.metadata, ...(goal.incomplete ? { 'factory.incomplete': true } : {}) },
    },
  };
}

/** The finished run of one model or tool step, nested under its goal. */
export function stepRun(goal: TraceGoal, step: TraceStep, project?: string): LangSmithRun {
  const parent = placeGoal(goal);
  const position = goal.steps.indexOf(step);
  const fields = plain(step.fields);
  return {
    ...runIdentity(place(`${goal.goalId}#${position}`, step.startAt, position, parent), parent),
    ...(project !== undefined ? { session_name: project } : {}),
    name: stepName(step, fields),
    run_type: step.kind === 'tool' ? 'tool' : 'llm',
    end_time: isoMicros(step.at, position),
    inputs: { goalId: goal.goalId },
    outputs: fields,
    ...(fields['outcome'] === 'refused' ? { error: String(fields['reason'] ?? 'refused') } : {}),
    extra: {
      metadata: {
        'corellia.goal.id': goal.goalId,
        ...(step.usage !== undefined ? { usage_metadata: usageMetadata(step.usage) } : {}),
      },
    },
  };
}

/** What the step did, in the terms a trace reader scans for: the tool, the judge, or the event itself. */
function stepName(step: TraceStep, fields: Plain): string {
  return String(fields['tool'] ?? fields['judgeType'] ?? step.name);
}

function usageMetadata(usage: Usage): Record<string, unknown> {
  return {
    input_tokens: usage.promptTokens,
    output_tokens: usage.completionTokens,
    total_tokens: usage.promptTokens + usage.completionTokens,
    ...(usage.cachedPromptTokens !== undefined
      ? { input_token_details: { cache_read: usage.cachedPromptTokens } }
      : {}),
    ...(usage.costUsd !== undefined ? { total_cost: usage.costUsd } : {}),
  };
}

// ── Placement ─────────────────────────────────────────────────────────────────

function placeGoal(goal: TraceGoal): Placement {
  const parent = goal.parent === undefined ? undefined : placeGoal(goal.parent);
  return place(goal.goalId, goal.startAt, goal.position, parent);
}

function place(seed: string, startAt: number, position: number, parent: Placement | undefined): Placement {
  const id = runId(`${parent?.id ?? ''}/${seed}`, startAt);
  const startTime = isoMicros(startAt, position);
  const segment = `${startTime.replace(/[-:.]/g, '')}${id}`;
  return {
    id,
    traceId: parent?.traceId ?? id,
    dottedOrder: parent === undefined ? segment : `${parent.dottedOrder}.${segment}`,
    startTime,
  };
}

function runIdentity(
  at: Placement,
  parent: Placement | undefined,
): Pick<LangSmithRun, 'id' | 'trace_id' | 'dotted_order' | 'parent_run_id' | 'start_time'> {
  return {
    id: at.id,
    trace_id: at.traceId,
    dotted_order: at.dottedOrder,
    ...(parent !== undefined ? { parent_run_id: parent.id } : {}),
    start_time: at.startTime,
  };
}

/**
 * A UUIDv7 (the form LangSmith recommends) whose time is the run's start and
 * whose random bits are a hash of `seed`. Deterministic, so a goal's opening and
 * closing records name the same run; and distinct per start time, so running the
 * same goal again is a new trace.
 */
function runId(seed: string, startAt: number): string {
  const time = Math.trunc(startAt).toString(16).padStart(12, '0');
  const hash = createHash('sha256').update(`run:${seed}`).digest('hex');
  const variant = ((parseInt(hash[3]!, 16) & 0x3) | 0x8).toString(16);
  return [
    time.slice(0, 8),
    time.slice(8, 12),
    `7${hash.slice(0, 3)}`,
    `${variant}${hash.slice(4, 7)}`,
    hash.slice(7, 19),
  ].join('-');
}

/** Wall-clock ms as an ISO instant, with `position` in the microsecond digits. */
function isoMicros(ms: number, position: number): string {
  const micros = Math.min(position, 999).toString().padStart(3, '0');
  return `${new Date(ms).toISOString().slice(0, -1)}${micros}Z`;
}

function plain(fields: TraceFields): Plain {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, plainValue(value)]));
}

function plainValue(value: TraceValue): string | number | boolean {
  if (typeof value !== 'object') return value;
  return 'int' in value ? value.int : value.double;
}
