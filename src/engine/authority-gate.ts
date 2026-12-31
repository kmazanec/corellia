import type { Authority, DecisionBrief } from '../contract/decision.js';
import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { RiskClass } from '../contract/risk.js';
import type { Report } from '../contract/report.js';
import { authorityBrief, blockedReport } from './reports.js';
import type { TreeState } from './tree-spend.js';

type BriefResolution = 'deny' | 'park' | 'bounce' | 'answered';
type BriefHandler = (brief: DecisionBrief) => Promise<BriefResolution>;

/** Rules on what a gated goal wants to do; undefined when nobody has ruled on it yet. */
export type GateAuthority = (
  goal: Goal,
  risk: RiskClass,
  wanted: Authority,
) => Promise<'granted' | 'denied' | undefined>;

export interface AuthorityGateParams {
  shouldGate: boolean;
  goal: Goal;
  risk: RiskClass;
  wanted: Authority;
  store: EventStore;
  now: () => number;
  onGate: GateAuthority | undefined;
  onBrief: BriefHandler | undefined;
  deniedMessage: (brief: DecisionBrief) => string;
}

/**
 * Let a gated goal through only on a grant. Where nobody has ruled, a person is
 * asked; with nobody to ask, the answer is no. Null means the goal may go on.
 */
export async function runAuthorityGate(params: AuthorityGateParams): Promise<Report | null> {
  if (!params.shouldGate) return null;

  const { goal, store, now } = params;
  const ruling = await params.onGate?.(goal, params.risk, params.wanted);
  if (ruling === 'granted') {
    await store.append({ type: 'gate-decision', at: now(), goalId: goal.id, resolution: 'granted' });
    return null;
  }

  const brief: DecisionBrief = {
    ...authorityBrief(goal, params.wanted),
    ...(ruling === undefined ? { waits: true } : {}),
  };
  const resolution = params.onBrief ? await params.onBrief(brief) : brief.onTimeout;
  const waiting = resolution === 'park';
  if (!waiting) {
    await store.append({ type: 'gate-decision', at: now(), goalId: goal.id, resolution: 'denied' });
  }
  await store.append({ type: 'blocked', at: now(), goalId: goal.id, brief, resolution });
  const report = blockedReport(waiting ? `Waiting for a person: ${brief.question}` : params.deniedMessage(brief));
  await store.append({ type: 'emitted', at: now(), goalId: goal.id, report });
  return report;
}

/**
 * `onBrief`, noting on the tree every authority gate that no later round could
 * get past: one still waiting for a person, or one closed on files already
 * written. A goal refused at `entry` wrote nothing, so its parent may still plan
 * around it.
 */
export function noteClosedGates(
  onBrief: BriefHandler | undefined,
  treeState: TreeState,
  gate: 'entry' | 'emission',
): BriefHandler {
  return async (brief) => {
    const resolution = onBrief ? await onBrief(brief) : brief.onTimeout;
    if (brief.authority !== undefined && (resolution === 'park' || gate === 'emission')) {
      treeState.closedGate ??= brief.question;
    }
    return resolution;
  };
}
