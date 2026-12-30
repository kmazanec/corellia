/**
 * The arithmetic of spend caps (ADR-063): what an org may spend in a calendar
 * month, what it has spent, and what one job may cost now. Pure; the queues read
 * the rows and call these. Amounts are micro-dollars.
 *
 * Three caps can bind a job. The org's own and the commissioner's are set by the
 * org's admins and count what the org pays: the measured cost, plus the markup
 * when the org is billed. The third is set by a factory admin and counts, at
 * cost, what the org spends on the operator's key.
 */

import type { CommissionInput } from '../contract/brief.js';
import { DEFAULT_SPEND_CEILING_USD } from '../engine/tree-spend.js';
import { beforeMarkup, toMicros, toUsd, withMarkup } from './micro-dollars.js';

/** One cap, with what counts against it this month. A null cap bounds nothing. */
export interface SpendLine {
  capMicros: number | null;
  spentMicros: number;
  /** What running jobs may still spend. */
  reservedMicros: number;
}

/** Everything that bounds one org's jobs in the month open now. */
export interface OrgBudget {
  /** The org's name, for people. */
  login: string;
  org: SpendLine;
  /** Spend on the operator's key, at cost. */
  house: SpendLine;
  /** By GitHub user id. */
  users: ReadonlyMap<string, SpendLine>;
  payer: Payer;
}

/** What the org's next job would run on. */
export interface Payer {
  onHouseKey: boolean;
  /** Zero unless the org is billed. */
  markupBps: number;
}

export interface Caps {
  org: number | null;
  house: number | null;
  /** By GitHub user id. */
  users: ReadonlyMap<string, number>;
}

/** Money spent by a job that stopped, or held for one still running. */
export interface SpendEntry {
  /** GitHub's id for whoever commissioned the job; null when no user did. */
  userId: string | null;
  onHouseKey: boolean;
  /** At the provider's price. */
  costMicros: number;
  /** As it counts against the org's and the user's caps. */
  countedMicros: number;
}

/** The parts of a job a cap looks at. */
export interface CappedJob {
  /** For people to read; caps go by the id. */
  commissionedBy: string | null;
  commissionedById: string | null;
  attempts: number;
  input: Pick<CommissionInput, 'spendCeilingUsd'>;
}

/** The calendar month, in UTC, that `now` falls in. */
export function spendPeriod(now: number): { start: number; end: number } {
  const at = new Date(now);
  const month = (offset: number) => Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + offset, 1);
  return { start: month(0), end: month(1) };
}

/** What a run is given to spend by the input it was claimed with. */
export const grantedMicros = (input: CappedJob['input']): number => toMicros(input.spendCeilingUsd ?? DEFAULT_SPEND_CEILING_USD);

/** What a running job holds of the caps: the ceiling it was given, as if spent. */
export function reservation(job: { commissionedById: string | null; onHouseKey: boolean; grantedMicros: number; markupBps: number }): SpendEntry {
  const { commissionedById: userId, onHouseKey, grantedMicros: costMicros, markupBps } = job;
  return { userId, onHouseKey, costMicros, countedMicros: withMarkup(costMicros, markupBps) };
}

export function orgBudget(org: { login: string; payer: Payer; caps: Caps; spent: readonly SpendEntry[]; reserved: readonly SpendEntry[] }): OrgBudget {
  const { login, payer, caps, spent, reserved } = org;
  const counted = (entries: readonly SpendEntry[]) => entries.reduce((sum, e) => sum + e.countedMicros, 0);
  const atCost = (entries: readonly SpendEntry[]) => entries.reduce((sum, e) => sum + (e.onHouseKey ? e.costMicros : 0), 0);
  const by = (entries: readonly SpendEntry[], user: string) => entries.filter((e) => e.userId === user);
  const users = new Set([...caps.users.keys(), ...[...spent, ...reserved].flatMap((e) => e.userId ?? [])]);
  return {
    login,
    payer,
    org: { capMicros: caps.org, spentMicros: counted(spent), reservedMicros: counted(reserved) },
    house: { capMicros: caps.house, spentMicros: atCost(spent), reservedMicros: atCost(reserved) },
    users: new Map(
      [...users].sort().map((user) => [
        user,
        { capMicros: caps.users.get(user) ?? null, spentMicros: counted(by(spent, user)), reservedMicros: counted(by(reserved, user)) },
      ]),
    ),
  };
}

/** The budget as it stands once every running job has stopped without spending more. */
export function withoutReservations(budget: OrgBudget): OrgBudget {
  const settled = (line: SpendLine): SpendLine => ({ ...line, reservedMicros: 0 });
  return {
    ...budget,
    org: settled(budget.org),
    house: settled(budget.house),
    users: new Map([...budget.users].map(([user, line]) => [user, settled(line)])),
  };
}

/**
 * Why the caps do not let `job` start, or null when they do.
 *
 * As with a standing envelope, a job that has never run needs the whole ceiling
 * it asks for, so a tree is not started on dollars that cannot finish it. One
 * that asks for none takes the factory's default or whatever is left, and so
 * does one that has run before.
 */
export function capProblem(job: CappedJob, budget: OrgBudget): string | null {
  const tightest = tightestLimit(job, budget);
  if (tightest === null || tightest.leftMicros >= neededMicros(job)) return null;
  const { name, owner, capMicros, spentMicros, reservedMicros, markupBps } = tightest.limit;
  const held = reservedMicros > 0 ? ` and ${dollars(reservedMicros)} held by running jobs` : '';
  const asks = asksForCeiling(job) ? `, and the job may cost up to ${dollars(withMarkup(neededMicros(job), markupBps))}` : '';
  return `${name} cannot fund this job: ${dollars(spentMicros)} of ${dollars(capMicros)} spent this month${held}${asks}. ${owner} can raise it.`;
}

/** The dollar ceiling `job` runs under if it starts now: its own, or what the caps leave when that is less. */
export function cappedCeilingUsd(job: CappedJob, budget: OrgBudget): number {
  const own = job.input.spendCeilingUsd ?? DEFAULT_SPEND_CEILING_USD;
  const tightest = tightestLimit(job, budget);
  return tightest === null ? own : Math.min(own, toUsd(tightest.leftMicros));
}

// ── internals ───────────────────────────────────────────────────────────────

/** A cap that applies to one job. */
interface Limit extends SpendLine {
  capMicros: number;
  name: string;
  /** Who can raise it. */
  owner: string;
  /** How much more than its cost a job counts for here. */
  markupBps: number;
}

function limitsOn(job: CappedJob, { login, org, house, users, payer }: OrgBudget): Limit[] {
  const admin = `An admin of ${login}`;
  const { markupBps } = payer;
  const user = job.commissionedById === null ? undefined : users.get(job.commissionedById);
  const lines = [
    { ...org, name: `${login}'s spend cap`, owner: admin, markupBps },
    ...(user ? [{ ...user, name: `${job.commissionedBy}'s spend cap in ${login}`, owner: admin, markupBps }] : []),
    ...(payer.onHouseKey ? [{ ...house, name: `The limit on what ${login} spends on the factory's model key`, owner: 'A factory admin', markupBps: 0 }] : []),
  ];
  return lines.flatMap((line) => (line.capMicros === null ? [] : [{ ...line, capMicros: line.capMicros }]));
}

/** The cap that leaves the least, and what it leaves, at cost. Null when no cap applies. */
function tightestLimit(job: CappedJob, budget: OrgBudget): { limit: Limit; leftMicros: number } | null {
  const left = limitsOn(job, budget).map((limit) => ({
    limit,
    leftMicros: beforeMarkup(Math.max(0, limit.capMicros - limit.spentMicros - limit.reservedMicros), limit.markupBps),
  }));
  return left.sort((a, b) => a.leftMicros - b.leftMicros)[0] ?? null;
}

const asksForCeiling = (job: CappedJob): boolean => job.attempts === 0 && job.input.spendCeilingUsd !== undefined;

/** The least `job` can start on, at cost. */
const neededMicros = (job: CappedJob): number => (asksForCeiling(job) ? toMicros(job.input.spendCeilingUsd!) : 1);

const dollars = (micros: number): string => `$${toUsd(micros).toFixed(2)}`;
