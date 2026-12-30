/**
 * Spend caps in process memory: the reference semantics for the Postgres ledger
 * (ADR-063). It bills nobody, so every job counts at cost, and a job counts as
 * running on the operator's key unless its record says otherwise.
 */

import type { JobRecord } from '../contract/jobs.js';
import { toMicros } from './micro-dollars.js';
import { grantedMicros, orgBudget, reservation, spendPeriod, type Caps, type OrgBudget, type SpendEntry } from './spend-caps.js';

/** Whom a cap is on: a whole org, one of its users, or the org's use of the operator's key. */
export type CapHolder = 'org' | 'house' | { login: string };

interface SettledRun extends SpendEntry {
  jobId: string;
  orgId: string;
  at: number;
}

export class MemorySpend {
  readonly #caps = new Map<string, Caps>();
  readonly #settled: SettledRun[] = [];
  readonly #granted = new Map<string, number>();

  setCap(orgId: string, holder: CapHolder, capUsd: number | null): void {
    const caps = this.#caps.get(orgId) ?? { org: null, house: null, users: new Map<string, number>() };
    const cap = capUsd === null ? null : toMicros(capUsd);
    if (typeof holder === 'string') {
      this.#caps.set(orgId, { ...caps, [holder]: cap });
      return;
    }
    const users = new Map(caps.users);
    if (cap === null) users.delete(holder.login.toLowerCase());
    else users.set(holder.login.toLowerCase(), cap);
    this.#caps.set(orgId, { ...caps, users });
  }

  /** Hold for `job`, about to run, the ceiling it is given. */
  grant(job: JobRecord): void {
    this.#granted.set(job.id, grantedMicros(job.input));
  }

  /** Count what `job`, now stopped, has spent since it was last settled. `totalUsd` is its spend over every run. */
  settle(job: JobRecord, totalUsd: number, now: number): void {
    if (job.orgId === null) return;
    const earlier = this.#settled.reduce((sum, run) => sum + (run.jobId === job.id ? run.costMicros : 0), 0);
    const costMicros = toMicros(totalUsd) - earlier;
    if (costMicros <= 0) return;
    const { id: jobId, orgId, commissionedBy: login } = job;
    this.#settled.push({ jobId, orgId, login, onHouseKey: onHouseKey(job), costMicros, countedMicros: costMicros, at: now });
  }

  /** The budget of every org with a cap, given every job running now. */
  budgets(running: readonly JobRecord[], now: number): Map<string, OrgBudget> {
    const { start } = spendPeriod(now);
    return new Map(
      [...this.#caps].map(([orgId, caps]) => [
        orgId,
        orgBudget({
          login: orgId,
          payer: { onHouseKey: true, markupBps: 0 },
          caps,
          spent: this.#settled.filter((run) => run.orgId === orgId && run.at >= start),
          reserved: running.filter((job) => job.orgId === orgId).map((job) => this.#reservedBy(job)),
        }),
      ]),
    );
  }

  #reservedBy(job: JobRecord): SpendEntry {
    const held = this.#granted.get(job.id) ?? grantedMicros(job.input);
    return reservation({ commissionedBy: job.commissionedBy, onHouseKey: onHouseKey(job), grantedMicros: held, markupBps: 0 });
  }
}

const onHouseKey = (job: JobRecord): boolean => job.keySource !== 'org';
