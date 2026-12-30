/**
 * The neutral trace: the factory's event stream folded into goals and steps,
 * before any backend's wire format. The goal tree already is a trace tree; this
 * module is the one place that says how, so every trace adapter renders the same
 * goals, the same timeline, and the same outcome (docs/observability.md).
 *
 * The fold is incremental because sinks see a run as it happens. Each event
 * yields at most one signal: a goal opened, a step was recorded on an open goal,
 * or a goal closed. An adapter acts on the signals its backend needs and ignores
 * the rest.
 *
 * The log records when something finished, never when it began. A step's start is
 * therefore inferred: the moment of the goal's previous activity, where a child
 * goal closing counts as activity of its parent.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { Usage } from '../contract/goal.js';

/** A field value, typed the way trace backends distinguish them. */
export type TraceValue = string | boolean | { int: number } | { double: number };
export type TraceFields = Record<string, TraceValue>;

/**
 * One thing that happened on a goal's timeline. `model` steps are the ones where
 * a brain answered (the event carries usage), `tool` steps are brokered tool
 * calls, and everything else is an `event`: the engine's own bookkeeping.
 */
export interface TraceStep {
  kind: 'model' | 'tool' | 'event';
  /** The event type, e.g. `judge-verdict`. */
  name: string;
  startAt: number;
  at: number;
  fields: TraceFields;
  usage?: Usage;
}

/** One goal, from the moment it was received until it closed. */
export interface TraceGoal {
  goalId: string;
  parentId: string | null;
  /** The parent as this projection saw it; absent for a root, or when the parent was never seen. */
  parent?: TraceGoal;
  /** The tree's root goal. */
  rootId: string;
  /** How many steps the parent had taken when this goal opened: its place among them. */
  position: number;
  goalType: string;
  title: string;
  startAt: number;
  /** The goal's latest activity, and its end once it is closed. */
  lastAt: number;
  steps: TraceStep[];
  /** Usage summed over the goal's own model steps, not its children's. */
  usage?: Usage;
  /** Why the goal is in error: its blockers, its question, or a verdict that failed. */
  error?: string;
  /** How the goal closed. Absent while it is open, and for one cut off by {@link TraceProjection.closeOpen}. */
  outcome?: 'delivered' | 'blocked';
  /** How a `blocked` brief was resolved. */
  resolution?: string;
  /** True for a goal still running when the trace was drained. */
  incomplete: boolean;
}

export type TraceSignal =
  | { kind: 'opened'; goal: TraceGoal }
  | { kind: 'step'; goal: TraceGoal; step: TraceStep }
  | { kind: 'closed'; goal: TraceGoal };

export class TraceProjection {
  readonly #open = new Map<string, TraceGoal>();
  /** Every goal of a live tree, open or closed, so late children still find their parent. */
  readonly #known = new Map<string, TraceGoal>();

  /** Fold one event. Events for a goal that is not open carry no signal. */
  fold(event: FactoryEvent): TraceSignal | undefined {
    if (event.type === 'goal-received') return this.#openGoal(event);

    const goal = this.#open.get(event.goalId);
    if (goal === undefined) return undefined;

    switch (event.type) {
      case 'emitted':
        return this.#closeGoal(goal, event.at, event.report.blockers);
      case 'blocked':
        goal.resolution = event.resolution;
        return this.#closeGoal(goal, event.at, [event.brief.question]);
      default:
        return recordStep(goal, event);
    }
  }

  /** Close every goal still open, marked incomplete, so a drain loses nothing. */
  closeOpen(): TraceGoal[] {
    const goals = [...this.#open.values()];
    for (const goal of goals) goal.incomplete = true;
    this.#open.clear();
    this.#known.clear();
    return goals;
  }

  #openGoal(event: Extract<FactoryEvent, { type: 'goal-received' }>): TraceSignal | undefined {
    if (this.#open.has(event.goalId)) return undefined;
    const { parentId } = event.goal;
    const parent = parentId === null ? undefined : this.#known.get(parentId);
    const goal: TraceGoal = {
      goalId: event.goalId,
      parentId,
      ...(parent !== undefined ? { parent } : {}),
      rootId: parent?.rootId ?? rootFromGoalId(parentId ?? event.goalId),
      position: parent?.steps.length ?? 0,
      goalType: event.goal.type,
      title: event.goal.title,
      startAt: event.at,
      lastAt: event.at,
      steps: [],
      incomplete: false,
    };
    this.#open.set(goal.goalId, goal);
    this.#known.set(goal.goalId, goal);
    return { kind: 'opened', goal };
  }

  #closeGoal(goal: TraceGoal, at: number, reasons: string[]): TraceSignal {
    goal.lastAt = at;
    if (goal.parent !== undefined) goal.parent.lastAt = Math.max(goal.parent.lastAt, at);
    goal.outcome = reasons.length > 0 ? 'blocked' : 'delivered';
    if (reasons.length > 0) goal.error = reasons.join(' | ');
    this.#open.delete(goal.goalId);
    if (goal.parentId === null) this.#forgetTree(goal.rootId);
    return { kind: 'closed', goal };
  }

  #forgetTree(rootId: string): void {
    for (const goal of this.#known.values()) {
      if (goal.rootId === rootId && !this.#open.has(goal.goalId)) this.#known.delete(goal.goalId);
    }
  }
}

function recordStep(goal: TraceGoal, event: FactoryEvent): TraceSignal {
  const usage = usageOf(event);
  const step: TraceStep = {
    kind: usage !== undefined ? 'model' : event.type === 'tool-call' ? 'tool' : 'event',
    name: event.type,
    startAt: goal.lastAt,
    at: event.at,
    fields: stepFields(event),
    ...(usage !== undefined ? { usage } : {}),
  };
  goal.steps.push(step);
  goal.lastAt = event.at;
  if (usage !== undefined) goal.usage = addUsage(goal.usage, usage);
  if ((event.type === 'judge-verdict' || event.type === 'deterministic-checked') && !event.verdict.pass) {
    goal.error = `${event.type} failed`;
  }
  return { kind: 'step', goal, step };
}

/** The tree-root segment of a slash-nested goal id (`root/a/b` → `root`), for a goal whose ancestors were never seen. */
function rootFromGoalId(goalId: string): string {
  const slash = goalId.indexOf('/');
  return slash === -1 ? goalId : goalId.slice(0, slash);
}

/** The `usage` field of any event that carries one, or undefined. */
function usageOf(event: FactoryEvent): Usage | undefined {
  return 'usage' in event ? event.usage : undefined;
}

function addUsage(prior: Usage | undefined, next: Usage): Usage {
  if (prior === undefined) return { ...next };
  const cached = addOptional(prior.cachedPromptTokens, next.cachedPromptTokens);
  const costUsd = addOptional(prior.costUsd, next.costUsd);
  return {
    promptTokens: prior.promptTokens + next.promptTokens,
    completionTokens: prior.completionTokens + next.completionTokens,
    ...(cached !== undefined ? { cachedPromptTokens: cached } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

function addOptional(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

/** The salient fields of an event. Artifact bodies, prompts, and tool arguments are never among them. */
function stepFields(event: FactoryEvent): TraceFields {
  switch (event.type) {
    case 'child-spawned':
      // The nesting itself comes from the child's own parentId; this keeps the dependency edge.
      return {
        'corellia.child.id': event.childId,
        'corellia.child.type': event.childType,
        'corellia.child.dependsOn': event.dependsOn.join(','),
      };
    case 'decided':
      return { 'decision.kind': event.decision.kind };
    case 'tool-call':
      return {
        tool: event.tool,
        outcome: event.outcome,
        ...(event.reason !== undefined ? { reason: event.reason } : {}),
      };
    case 'step':
      return { index: { int: event.index }, outputKind: event.outputKind };
    case 'judge-verdict':
      return { judgeType: event.judgeType, tier: event.tier, pass: event.verdict.pass };
    case 'deterministic-checked':
      return { pass: event.verdict.pass };
    case 'tier-escalated':
      return { from: event.from, to: event.to };
    case 'repair-applied':
      return { prescriptions: event.prescriptions.join('; ') };
    case 'script-ran':
      return { command: event.command, exitStatus: { int: event.exitStatus ?? -1 } };
    case 'capture-ran':
      return { captureName: event.captureName, ok: event.ok };
    case 'ceiling-reached':
      return { spentUsd: { double: event.spentUsd }, ceilingUsd: { double: event.ceilingUsd } };
    case 'budget-exhausted':
      return { dimension: event.dimension };
    default:
      return {};
  }
}
