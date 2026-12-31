/**
 * Where a running tree's questions wait for a person. The engine brings every
 * brief here. The desk holds the ones only a person can answer, under the
 * commission whose tree asked, and lets gated goals through on what a person has
 * granted that commission.
 */

import type { Authority, DecisionBrief } from '../contract/decision.js';
import type { GateAuthority } from '../engine/authority-gate.js';
import { covers, unanswered } from './questions.js';

export type BriefHandler = (brief: DecisionBrief) => Promise<'deny' | 'park' | 'bounce' | 'answered'>;

export class QuestionDesk {
  readonly #running: () => Iterable<string>;
  readonly #unattended: boolean;
  readonly #held = new Map<string, DecisionBrief>();
  readonly #grants = new Map<string, Authority[]>();

  /** `running` names the commissions with a tree in flight; `unattended` means nobody will ever answer. */
  constructor(opts: { running: () => Iterable<string>; unattended: boolean }) {
    this.#running = opts.running;
    this.#unattended = opts.unattended;
  }

  /** Hold a question for a person, or give a brief that asks nobody its own timeout value. */
  readonly onBrief: BriefHandler = async (brief) => {
    const commission = this.#commissionOf(brief.links[0]);
    const forPerson = brief.waits === true || brief.onTimeout === 'park';
    if (!forPerson || commission === undefined) return brief.onTimeout;
    if (this.#unattended) return unanswered(brief);
    this.#held.set(commission, brief);
    return 'park';
  };

  /** A person's grant, when this commission holds one that covers all of `wanted`. */
  readonly onGate: GateAuthority = async (goal, _risk, wanted) => {
    const commission = this.#commissionOf(goal.id);
    const grants = commission === undefined ? [] : (this.#grants.get(commission) ?? []);
    return covers(grants, wanted) ? 'granted' : undefined;
  };

  /** What a person has granted the commission, for the run about to start. */
  grant(commission: string, grants: Authority[]): void {
    this.#grants.set(commission, grants);
  }

  /** End the commission's run: its grants lapse, and the last question it left open is returned. */
  close(commission: string): DecisionBrief | undefined {
    const brief = this.#held.get(commission);
    this.#held.delete(commission);
    this.#grants.delete(commission);
    return brief;
  }

  /** The running commission whose tree holds `goalId`: a goal's id starts with its root's. */
  #commissionOf(goalId: string | undefined): string | undefined {
    if (goalId === undefined) return undefined;
    return [...this.#running()]
      .filter((commission) => goalId === commission || goalId.startsWith(`${commission}/`))
      .sort((a, b) => b.length - a.length)[0];
  }
}
