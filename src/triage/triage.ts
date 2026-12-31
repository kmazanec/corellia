/**
 * Admission triage (ADR-055, DESIGN.md "Admission"): what happens to work nobody
 * commissioned. Pure rules over the proposals on record; the caller holds the
 * lock that makes reading them and writing the outcome one step.
 *
 * Four outcomes. `merge`: the work is already proposed or already on its way, so
 * this is one more sighting of it. `reject`: a person has decided the same
 * evidence, too much is waiting already, or the same thing keeps changing.
 * `accept`: upkeep the operator allowed in advance. `hold`: everything else waits
 * for a person.
 *
 * Anybody who can edit an issue can make sightings, so what one subject may put
 * on the log is bounded: by {@link MAX_CHANGES_PER_HOUR} while it is admitted, and
 * by one refusal when it is not.
 */

import type { FactoryEvent } from '../contract/events.js';
import { TERMINAL_JOB_STATES, type JobState } from '../contract/jobs.js';
import { TRIAGE_ACTOR } from '../contract/proposal.js';
import type { Candidate } from './candidate.js';
import { placeKey, RESOLVED, signalId, type ProposalRecord, type Subject } from './proposal-records.js';
import { isRefresh, joinRefreshes, refreshCovers } from './refresh-proposal.js';

/** How long a decision answers for the same evidence. Unchanged evidence may ask again after this. */
export const REMEMBER_MS = 30 * 86_400_000;
/** How long an allowed refresh waits for further merges, so a burst becomes one job. */
export const SETTLE_MS = 60 * 60_000;
/** Open proposals one repo may have waiting. A person's attention is the scarce thing here. */
export const MAX_OPEN_PER_REPO = 20;
/** Times an hour that proposals about one subject may be filed or updated. Later evidence waits for the next look at its source. */
export const MAX_CHANGES_PER_HOUR = 10;
export const HOUR_MS = 60 * 60_000;

/** What the operator allows to start without a person. Nothing, by default. */
export interface TriagePolicy {
  /** Whether merges to `repo` may start knowledge refreshes by themselves. */
  refreshesItself(repo: string): boolean;
}

export const HOLD_EVERYTHING: TriagePolicy = { refreshesItself: () => false };

export interface TriageContext {
  records: readonly ProposalRecord[];
  /** The state of each approved proposal's job, by job id. */
  jobs: ReadonlyMap<string, JobState>;
  /** How often each proposal was filed or updated in the last {@link HOUR_MS}, by its id. */
  changes: ReadonlyMap<string, number>;
  policy: TriagePolicy;
  now: number;
}

export type Triage =
  | { outcome: 'hold'; reason: string }
  /**
   * `final` is false when a later sighting of the same evidence may do better.
   * `silent` when the log already says why, so that nothing is added to it.
   */
  | { outcome: 'reject'; reason: string; final: boolean; silent: boolean }
  /** `update` is the open proposal's new content, or null when this sighting adds nothing to it. */
  | { outcome: 'merge'; reason: string; into: string; update: Candidate | null };

/** Decide what to do with a new sighting. Whether held work may then start is {@link mayStart}'s to say. */
export function triage(candidate: Candidate, ctx: TriageContext): Triage {
  const sameWork = ctx.records.filter((r) => isAbout(r, candidate));
  return (
    joinOpen(candidate, sameWork, ctx) ??
    joinRunning(candidate, sameWork, ctx) ??
    refuseRepeat(candidate, sameWork, ctx) ??
    refuseChurn(candidate, sameWork, ctx) ??
    refuseFlood(candidate, sameWork, ctx) ??
    hold(candidate, ctx.policy)
  );
}

/** Why an open proposal may become a job without a person, or null when it may not. */
export function mayStart(record: ProposalRecord, policy: TriagePolicy, now: number): string | null {
  const { proposal } = record;
  if (record.state !== 'open' || proposal.repo === null || !isRefresh(proposal) || !policy.refreshesItself(proposal.repo)) return null;
  return now - record.filedAt >= SETTLE_MS ? 'the operator lets this repo refresh its knowledge after merges' : null;
}

/** The events that put `verdict` on the log. A sighting that changes nothing leaves no trace. */
export function triageEvents(candidate: Candidate, verdict: Triage, at: number): FactoryEvent[] {
  const { id } = candidate;
  if (verdict.outcome === 'merge') {
    if (verdict.update === null) return [];
    return [...sighting(candidate, at), { type: 'proposal-updated', at, goalId: verdict.into, proposal: verdict.update, reason: verdict.reason }];
  }
  if (verdict.outcome === 'reject' && verdict.silent) return [];
  const filed: FactoryEvent = { type: 'proposal-filed', at, goalId: id, proposal: candidate, reason: verdict.reason };
  if (verdict.outcome === 'hold') return [...sighting(candidate, at), filed];
  return [...sighting(candidate, at), filed, { type: 'proposal-decided', at, goalId: id, proposalId: id, decision: 'rejected', by: TRIAGE_ACTOR, reason: verdict.reason }];
}

/** Withdraw the open proposal about `subject`: what prompted it is gone. */
export function withdrawalEvents(subject: Subject, reason: string, records: readonly ProposalRecord[], at: number): FactoryEvent[] {
  return records
    .filter((r) => r.state === 'open' && isAbout(r, subject))
    .map(({ proposal: { id } }) => ({ type: 'proposal-decided', at, goalId: id, proposalId: id, decision: 'rejected', by: TRIAGE_ACTOR, reason }));
}

/**
 * Record that a problem which can come back is over. The open proposal is
 * withdrawn, and an earlier decision no longer answers for the same evidence.
 */
export function resolutionEvents(subject: Subject, reason: string, records: readonly ProposalRecord[], at: number): FactoryEvent[] {
  if (!records.some((r) => isAbout(r, subject) && !r.resolved)) return [];
  const channel = channelOf(subject);
  return [
    ...withdrawalEvents(subject, reason, records, at),
    { type: 'signal-received', at, goalId: `signal:${channel}`, channel, signalId: signalId(subject, RESOLVED), summary: reason },
  ];
}

// ── The rules, in the order they are asked ──────────────────────────────────

function joinOpen(candidate: Candidate, sameWork: ProposalRecord[], ctx: TriageContext): Triage | null {
  const open = sameWork.find((r) => r.state === 'open');
  if (open === undefined) return null;
  const { id, commission, evidenceDigest } = open.proposal;
  if (evidenceDigest === candidate.evidenceDigest) return { outcome: 'merge', into: id, update: null, reason: `already proposed as ${id}` };
  // A merge is looked at once, so a category it adds is taken at any rate; there are only so many.
  const addsCategory = isRefresh(candidate) && !refreshCovers(open.proposal, candidate);
  if (isChurning(sameWork, ctx) && !addsCategory) return { outcome: 'merge', into: id, update: null, reason: `${id} has changed ${MAX_CHANGES_PER_HOUR} times in an hour; it takes newer evidence later` };
  const next = isRefresh(candidate) ? joinRefreshes(open.proposal, candidate) : candidate;
  // The open proposal keeps its ids: a link to it, or a decision on it, stays good.
  const update = { ...next, id, commission: { ...next.commission, id: commission.id } };
  return { outcome: 'merge', into: id, update, reason: 'newer evidence about the same work' };
}

function joinRunning(candidate: Candidate, sameWork: ProposalRecord[], ctx: TriageContext): Triage | null {
  for (const { proposal } of sameWork) {
    const state = ctx.jobs.get(proposal.commission.id);
    if (state === undefined || TERMINAL_JOB_STATES.includes(state)) continue;
    // A refresh reads the repo when it starts, so only one that has not started will see this merge.
    if (isRefresh(candidate) && (state !== 'queued' || !refreshCovers(proposal, candidate))) continue;
    return { outcome: 'merge', into: proposal.id, update: null, reason: `job ${proposal.commission.id} is ${state} for the same work` };
  }
  return null;
}

/** A person has seen this evidence. Decisions triage took by itself are not answers a person gave. */
function refuseRepeat(candidate: Candidate, sameWork: ProposalRecord[], ctx: TriageContext): Triage | null {
  for (const { proposal, decision, state, resolved } of sameWork) {
    if (decision === null || resolved || (state === 'rejected' && decision.by === TRIAGE_ACTOR)) continue;
    if (proposal.evidenceDigest !== candidate.evidenceDigest || ctx.now - decision.at > REMEMBER_MS) continue;
    return { outcome: 'reject', final: true, silent: true, reason: `${proposal.id} was ${state} on the same evidence` };
  }
  return null;
}

/** Something that ends and begins again all the time, such as a label put on and taken off, is not filed anew each time. */
function refuseChurn(candidate: Candidate, sameWork: ProposalRecord[], ctx: TriageContext): Triage | null {
  if (isRefresh(candidate) || !isChurning(sameWork, ctx)) return null;
  return { outcome: 'reject', final: false, silent: true, reason: `this was proposed or changed ${MAX_CHANGES_PER_HOUR} times in an hour` };
}

const FLOODED = `${MAX_OPEN_PER_REPO} proposals already wait for a decision on this repo`;

/** A refresh is let through: there is one per repo, and its merges are not sighted twice. */
function refuseFlood(candidate: Candidate, sameWork: ProposalRecord[], { records }: TriageContext): Triage | null {
  if (isRefresh(candidate)) return null;
  const waiting = records.filter((r) => r.state === 'open' && placeKey(r.proposal) === placeKey(candidate)).length;
  if (waiting < MAX_OPEN_PER_REPO) return null;
  // Said once of a subject, however its evidence changes.
  const silent = sameWork.some((r) => r.decision?.by === TRIAGE_ACTOR && r.decision.reason === FLOODED);
  return { outcome: 'reject', final: false, silent, reason: FLOODED };
}

function hold(candidate: Candidate, policy: TriagePolicy): Triage {
  const startsLater = isRefresh(candidate) && candidate.repo !== null && policy.refreshesItself(candidate.repo);
  return {
    outcome: 'hold',
    reason: startsLater ? 'waits an hour for further merges, then starts by the operator\'s policy' : 'waits for a person',
  };
}

// ── What counts as the same ─────────────────────────────────────────────────

function isAbout({ proposal }: ProposalRecord, subject: Subject): boolean {
  return placeKey(proposal) === placeKey(subject) && proposal.dedupeKey === subject.dedupeKey;
}

function isChurning(sameWork: ProposalRecord[], { changes }: TriageContext): boolean {
  return sameWork.reduce((n, { proposal }) => n + (changes.get(proposal.id) ?? 0), 0) >= MAX_CHANGES_PER_HOUR;
}

/** An outside signal is an event in its own right, whatever triage made of it. */
function sighting(candidate: Candidate, at: number): FactoryEvent[] {
  if (candidate.source !== 'signal') return [];
  const channel = channelOf(candidate);
  return [{ type: 'signal-received', at, goalId: `signal:${channel}`, channel, signalId: signalId(candidate, candidate.evidenceDigest), summary: candidate.title }];
}

/** The part of a dedupe key before its colon names the channel it came through. */
function channelOf({ dedupeKey }: Subject): string {
  return dedupeKey?.split(':')[0] ?? 'unknown';
}
