/**
 * What a replay compares: the events that record where control went, each reduced
 * to the fields the engine's own rules decided.
 *
 * Everything else is left out on both sides. Wall-clock times, spend, artifact
 * bodies, and free-text details follow from the model or the machine, and events
 * from the sandbox, the memory, knowledge, and pattern stores, and the surfaces
 * around the engine have no counterpart in a replay, which runs none of them.
 */

import type { FactoryEvent } from '../contract/events.js';

type EventOf<K extends FactoryEvent['type']> = Extract<FactoryEvent, { type: K }>;
type ControlFields = Record<string, string | number | boolean>;

const CONTROL_FLOW: { readonly [K in FactoryEvent['type']]?: (event: EventOf<K>) => ControlFields } = {
  'goal-received': ({ goal }) => ({
    type: goal.type,
    parent: goal.parentId ?? 'none',
    title: goal.title,
    intent: goal.intent,
    scope: list(goal.scope),
    attempts: goal.budget.attempts,
    tokens: goal.budget.tokens,
    toolCalls: goal.budget.toolCalls,
    wallClockMs: goal.budget.wallClockMs,
  }),
  'risk-classified': ({ risk }) => ({ risk }),
  'gate-decision': ({ resolution }) => ({ resolution }),
  // The shape is only the key a goal was looked up by; what the lookup found is what steers it.
  'pattern-consulted': ({ status }) => ({ status }),
  decided: ({ decision }) => ({
    kind: decision.kind,
    ...(decision.kind === 'split'
      ? { children: list(decision.children.map((c) => `${c.localId}:${c.type}(${c.dependsOn.join('+')})`)) }
      : {}),
    ...(decision.kind === 'block' ? { question: withoutAmounts(decision.brief.question) } : {}),
  }),
  'child-spawned': ({ childId, childType, dependsOn }) => ({ childId, childType, dependsOn: list(dependsOn) }),
  'dependency-degraded': ({ dependency }) => ({ dependency }),
  produced: () => ({}),
  step: ({ index, outputKind }) => ({ index, outputKind }),
  'tool-call': ({ tool, outcome }) => ({ tool, outcome }),
  'malformation-reprompt': () => ({}),
  'deterministic-checked': ({ verdict }) => ({
    pass: verdict.pass,
    ...(verdict.failureSignature !== undefined ? { signature: verdict.failureSignature } : {}),
  }),
  'judge-verdict': ({ judgeType, verdict, tier }) => ({ judge: judgeType, pass: verdict.pass, tier }),
  'repair-applied': ({ prescriptions }) => ({ prescriptions: list(prescriptions) }),
  'tier-escalated': ({ from, to }) => ({ from, to }),
  'budget-exhausted': ({ dimension }) => ({ dimension }),
  'ceiling-reached': ({ ceilingUsd }) => ({ ceilingUsd }),
  'round-started': ({ round }) => ({ round }),
  'round-assessed': ({ round, passingCount, criteriaTotal, judgeVerdict, outcome }) => ({
    round,
    passing: passingCount,
    criteria: criteriaTotal,
    accepted: judgeVerdict.pass,
    outcome,
  }),
  blocked: ({ brief, resolution }) => ({ question: withoutAmounts(brief.question), resolution }),
  emitted: ({ report }) => ({ blockers: report.blockers.length }),
};

/**
 * Shares are rescaled when a recorded split is accepted again, which can move a
 * child's budget slice by one unit without any rule having changed.
 */
const ROUNDED_FIELDS: ReadonlySet<string> = new Set(['tokens', 'toolCalls', 'wallClockMs']);

const MAX_FIELD_LENGTH = 300;

/** Whether a replay compares this event at all. */
export function isControlFlow(event: FactoryEvent): boolean {
  // The provider adapter logs its own re-prompts under the same type; only the
  // step loop's recovery turns the loop toward a forced emit.
  if (event.type === 'malformation-reprompt') return event.detail.includes('forcing a clean emit');
  return CONTROL_FLOW[event.type] !== undefined;
}

/** Whether two events took the same turn for the same goal. */
export function sameControlFlow(a: FactoryEvent, b: FactoryEvent): boolean {
  if (a.type !== b.type || a.goalId !== b.goalId) return false;
  const left = controlFields(a);
  const right = controlFields(b);
  const names = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...names].every((name) => sameField(name, left[name], right[name]));
}

/** One line naming the event and the fields a replay compares. */
export function describeControlFlow(event: FactoryEvent): string {
  const fields = Object.entries(controlFields(event)).map(([name, value]) => `${name}=${bounded(String(value))}`);
  return [event.type, ...fields].join(' ');
}

function controlFields(event: FactoryEvent): ControlFields {
  const fieldsOf = CONTROL_FLOW[event.type] as ((event: FactoryEvent) => ControlFields) | undefined;
  return fieldsOf?.(event) ?? {};
}

function sameField(name: string, a: ControlFields[string] | undefined, b: ControlFields[string] | undefined): boolean {
  if (ROUNDED_FIELDS.has(name) && typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1;
  return a === b;
}

function list(values: readonly string[]): string {
  return `[${values.join(', ')}]`;
}

/** Spend varies with what the provider billed, so a quoted amount is not a rule's output. */
function withoutAmounts(question: string): string {
  return question.replace(/\$\d+(\.\d+)?/g, '$…');
}

function bounded(value: string): string {
  return value.length <= MAX_FIELD_LENGTH ? value : `${value.slice(0, MAX_FIELD_LENGTH)}…`;
}
