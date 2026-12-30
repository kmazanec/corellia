/**
 * OTLP/HTTP JSON encoding: how a closed {@link TraceGoal} looks as an OTLP span,
 * the `resourceSpans` envelope around a batch of them, and the deterministic ids.
 *
 * This is the *format* half of the OTLP adapter — no I/O, no buffering. Which
 * events matter and which of their fields are salient is the neutral projection's
 * business (`trace-projection.ts`), not this module's.
 */

import { createHash } from 'node:crypto';
import type { Usage } from '../contract/goal.js';
import type { TraceFields, TraceGoal, TraceValue } from './trace-projection.js';

// ── OTLP JSON value/attribute shapes ──────────────────────────────────────────

type OtlpValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean };

interface OtlpAttribute {
  key: string;
  value: OtlpValue;
}

interface SpanEvent {
  timeUnixNano: string;
  name: string;
  attributes: OtlpAttribute[];
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpAttribute[];
  events: SpanEvent[];
  status: { code: number; message?: string };
}

interface OtlpTraceRequest {
  resourceSpans: {
    resource: { attributes: OtlpAttribute[] };
    scopeSpans: {
      scope: { name: string; version: string };
      spans: OtlpSpan[];
    }[];
  }[];
}

/** SPAN_KIND_INTERNAL — the factory owns the whole tree. */
const SPAN_KIND_INTERNAL = 1;
const STATUS_UNSET = 0;
const STATUS_ERROR = 2;

/** Wrap a set of encoded spans in the OTLP resource/scope envelope. */
export function traceRequest(serviceName: string, spans: OtlpSpan[]): OtlpTraceRequest {
  return {
    resourceSpans: [
      {
        resource: { attributes: attributes({ 'service.name': serviceName }) },
        scopeSpans: [
          { scope: { name: 'corellia.eventlog', version: '1' }, spans },
        ],
      },
    ],
  };
}

/** Render a closed goal as its span. */
export function goalSpan(goal: TraceGoal): OtlpSpan {
  return {
    traceId: traceId(goal.rootId),
    spanId: spanId(goal.goalId),
    ...(goal.parentId !== null ? { parentSpanId: spanId(goal.parentId) } : {}),
    name: goal.title,
    kind: SPAN_KIND_INTERNAL,
    startTimeUnixNano: msToNano(goal.startAt),
    endTimeUnixNano: msToNano(goal.lastAt),
    attributes: attributes({
      'corellia.goal.id': goal.goalId,
      'corellia.goal.type': goal.goalType,
      ...(goal.usage !== undefined ? usageFields(goal.usage) : {}),
      ...(goal.resolution !== undefined ? { 'corellia.block.resolution': goal.resolution } : {}),
      ...(goal.incomplete ? { 'factory.incomplete': true } : {}),
    }),
    events: goal.steps.map((step) => ({
      timeUnixNano: msToNano(step.at),
      name: step.name,
      attributes: attributes(step.fields),
    })),
    status: goal.error !== undefined ? { code: STATUS_ERROR, message: goal.error } : { code: STATUS_UNSET },
  };
}

function usageFields(usage: Usage): TraceFields {
  return {
    'corellia.usage.prompt_tokens': { int: usage.promptTokens },
    'corellia.usage.completion_tokens': { int: usage.completionTokens },
    ...(usage.cachedPromptTokens !== undefined
      ? { 'corellia.usage.cached_prompt_tokens': { int: usage.cachedPromptTokens } }
      : {}),
    ...(usage.costUsd !== undefined ? { 'corellia.usage.cost_usd': { double: usage.costUsd } } : {}),
  };
}

// ── Ids ───────────────────────────────────────────────────────────────────────

/** 16-byte trace id as 32 hex chars, derived deterministically from the root goalId. */
function traceId(rootGoalId: string): string {
  return createHash('sha256').update(`trace:${rootGoalId}`).digest('hex').slice(0, 32);
}

/** 8-byte span id as 16 hex chars, derived deterministically from the goalId. */
function spanId(goalId: string): string {
  return createHash('sha256').update(`span:${goalId}`).digest('hex').slice(0, 16);
}

/** Wall-clock ms → OTLP nanosecond string. */
function msToNano(ms: number): string {
  return (BigInt(Math.trunc(ms)) * 1_000_000n).toString();
}

// ── Attributes ────────────────────────────────────────────────────────────────

function attributes(fields: TraceFields): OtlpAttribute[] {
  return Object.entries(fields).map(([key, value]) => ({ key, value: otlpValue(value) }));
}

function otlpValue(value: TraceValue): OtlpValue {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  return 'int' in value
    ? { intValue: Math.trunc(value.int).toString() }
    : { doubleValue: value.double };
}
