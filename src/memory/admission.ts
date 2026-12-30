/**
 * The one way a memory enters the store. Every write is checked against the
 * memories already in its namespace: a cheap screen looks for an opposed claim, a
 * judge settles what the screen suspects, and policy decides who stands. The
 * guarantee is that two claims found to be opposed are never both left eligible
 * for injection (ADR-060).
 */

import { createHash } from 'node:crypto';
import type { EventStore } from '../contract/events.js';
import type { MemoryPointer } from '../contract/goal.js';
import { compareSuspicions, suspectContradiction, type Suspicion } from './conflict-screen.js';
import { activeRecord, contradictedElsewhere, openConflicts, ruledAgainst } from './conflicts.js';
import type { ContradictionFinding, ContradictionJudge } from './contradiction-judge.js';
import { exclusively } from './exclusive.js';
import {
  foldMemoryLedger,
  namespaceOf,
  sameNamespace,
  type MemoryConflict,
  type MemoryLedger,
  type MemoryNamespace,
  type MemoryRecord,
} from './ledger.js';
import { parseLesson } from './lesson.js';
import { wordsOf } from './terms.js';

/** The most pairs one write sends to the judge. */
const MAX_JUDGED = 5;

export type AdmissionOutcome =
  /** Written. `superseded` names the provisional memories it replaced. */
  | { kind: 'admitted'; id: string; superseded: string[] }
  /** The same claim is already in force; nothing was written. */
  | { kind: 'known'; id: string }
  /** Not written, because it contradicts `existingId`. */
  | { kind: 'held'; id: string; existingId: string; resolution: 'kept-existing' | 'escalated' };

export interface AdmissionRequest {
  store: EventStore;
  /** Settles suspected contradictions; without one every suspicion waits for a person. */
  judge: ContradictionJudge | undefined;
  now: () => number;
  /** The goal that states the claim. */
  goalId: string;
  namespace: MemoryNamespace;
  content: string;
  /** Ids of memories the claim is about to replace, which it is not checked against. */
  replaces?: readonly string[];
}

/**
 * Admit a claim, or say why not. Reading the log, deciding, and appending happen
 * as one step per store within this process. Another process can still write
 * between the check and the append, so the log is read once more afterwards and
 * anything that arrived ahead of this claim is checked too.
 */
export async function admitMemory(request: AdmissionRequest): Promise<AdmissionOutcome> {
  const pointer = provisionalPointer(request.namespace, request.content);
  return exclusively(request.store, async () => {
    const before = foldMemoryLedger(await request.store.list());
    if (activeRecord(before, pointer.id) !== undefined) return { kind: 'known', id: pointer.id };

    const exempt = new Set([pointer.id, ...(request.replaces ?? [])]);
    const peers = peersOf(before, pointer, exempt);
    const decision = await decide(request, pointer, before, peers);
    if (decision.kind === 'hold') return hold(request, pointer, before, decision);
    await supersede(request, pointer, decision.opposed);
    await request.store.append({ type: 'memory-written', at: request.now(), goalId: request.goalId, pointer });

    for (const peer of peers) exempt.add(peer.pointer.id);
    const late = await checkLateArrivals(request, pointer, exempt);
    return late ?? { kind: 'admitted', id: pointer.id, superseded: decision.opposed.map((record) => record.pointer.id) };
  });
}

/** A memory's id is its layer, namespace, and claim, so one claim has one identity however often it is learned. */
export function memoryId(namespace: MemoryNamespace, content: string): string {
  const identity = JSON.stringify([namespace.layer, namespace.namespace ?? '', wordsOf(parseLesson(content).claim)]);
  return `mem:${createHash('sha256').update(identity).digest('hex').slice(0, 16)}`;
}

function provisionalPointer(namespace: MemoryNamespace, content: string): MemoryPointer {
  return {
    id: memoryId(namespace, content),
    ...namespaceOf(namespace),
    content,
    provenance: 'provisional',
  };
}

function peersOf(ledger: MemoryLedger, pointer: MemoryPointer, exempt: ReadonlySet<string>): MemoryRecord[] {
  return ledger.active.filter((record) => sameNamespace(record.pointer, pointer) && !exempt.has(record.pointer.id));
}

type Decision =
  | { kind: 'admit'; opposed: MemoryRecord[] }
  | { kind: 'hold'; existing: MemoryRecord; resolution: 'kept-existing' | 'escalated'; reason: string };

/**
 * Who stands. A person's ruling on these very claims holds, and needs no judge. A
 * trusted memory is never displaced by a new claim: the first dissent is recorded
 * and dropped, and a second from another tree goes to a person. A suspicion no
 * judge settled also goes to a person. Between two unproven claims the newer one
 * wins, since it was read from the newer state of the work.
 */
async function decide(
  request: AdmissionRequest,
  pointer: MemoryPointer,
  ledger: MemoryLedger,
  peers: readonly MemoryRecord[],
): Promise<Decision> {
  const ruledFor = peers.find((record) => ruledAgainst(ledger, pointer.id, record.pointer.id));
  if (ruledFor !== undefined) {
    return {
      kind: 'hold',
      existing: ruledFor,
      resolution: 'kept-existing',
      reason: 'a person already decided for the memory in force',
    };
  }

  const findings = await findContradictions(request, pointer, peers);

  const trusted = findings.find(({ finding, record }) => finding === 'contradictory' && isTrusted(record));
  if (trusted !== undefined) {
    const repeated = contradictedElsewhere(ledger, trusted.record.pointer.id, request.goalId);
    return {
      kind: 'hold',
      existing: trusted.record,
      resolution: repeated ? 'escalated' : 'kept-existing',
      reason: repeated
        ? 'a second, independent goal contradicts a trusted memory'
        : 'a new claim does not displace a trusted memory',
    };
  }

  const unsettled = findings.find(({ finding }) => finding === 'unsettled');
  if (unsettled !== undefined) {
    return {
      kind: 'hold',
      existing: unsettled.record,
      resolution: 'escalated',
      reason: 'the claims look opposed and no judge settled it',
    };
  }
  return {
    kind: 'admit',
    opposed: findings.filter(({ finding }) => finding === 'contradictory').map(({ record }) => record),
  };
}

/** Screen the peers, then judge the likeliest contradictions. */
async function findContradictions(
  request: AdmissionRequest,
  pointer: MemoryPointer,
  peers: readonly MemoryRecord[],
): Promise<{ record: MemoryRecord; finding: ContradictionFinding }[]> {
  const candidate = parseLesson(pointer.content);
  const suspects = peers
    .map((record) => ({ record, suspicion: suspectContradiction(candidate.claim, parseLesson(record.pointer.content).claim) }))
    .filter((pair): pair is { record: MemoryRecord; suspicion: Suspicion } => pair.suspicion !== null)
    .sort((a, b) => compareSuspicions(a.suspicion, b.suspicion));

  const findings: { record: MemoryRecord; finding: ContradictionFinding }[] = [];
  for (const [index, { record, suspicion }] of suspects.entries()) {
    if (index >= MAX_JUDGED) {
      // Past the limit, a single swapped word is let through as the other wording it
      // usually is; anything that reads as opposed still waits for a decision.
      if (suspicion.signal !== 'swapped') findings.push({ record, finding: 'unsettled' });
      continue;
    }
    const existing = parseLesson(record.pointer.content);
    const finding = await request.judge?.({ goalId: request.goalId, candidate, existing });
    findings.push({ record, finding: finding ?? 'unsettled' });
  }
  return findings;
}

/** Leave the claim out. A pair already waiting on a person is not reported again. */
async function hold(
  request: AdmissionRequest,
  pointer: MemoryPointer,
  ledger: MemoryLedger,
  decision: Extract<Decision, { kind: 'hold' }>,
): Promise<AdmissionOutcome> {
  const existingId = decision.existing.pointer.id;
  const waiting = openConflicts(ledger).some(
    (conflict) => conflict.candidate.id === pointer.id && conflict.existing.pointer.id === existingId,
  );
  if (waiting) return { kind: 'held', id: pointer.id, existingId, resolution: 'escalated' };
  await recordConflict(request, pointer, existingId, decision.resolution, decision.reason);
  return { kind: 'held', id: pointer.id, existingId, resolution: decision.resolution };
}

/**
 * Retire the memories a new claim displaces. The conflict is logged first and
 * carries the candidate, and the eviction comes before the write, so a crash at
 * any point leaves at most one of the two in force.
 */
async function supersede(
  request: AdmissionRequest,
  pointer: MemoryPointer,
  opposed: readonly MemoryRecord[],
): Promise<void> {
  for (const record of opposed) {
    await recordConflict(
      request,
      pointer,
      record.pointer.id,
      'superseded',
      'both claims are unproven, so the newer one stands',
    );
    await request.store.append({
      type: 'memory-evicted',
      at: request.now(),
      goalId: request.goalId,
      memoryId: record.pointer.id,
      reason: 'contradicted',
      supersededBy: pointer.id,
    });
  }
}

/**
 * Check the claim against memories another process wrote while this one was
 * deciding. Only those ahead of it in the log are its concern; a later writer
 * makes the same check and finds this claim. Returns the outcome when the claim
 * has to be withdrawn, or undefined when it stands.
 */
async function checkLateArrivals(
  request: AdmissionRequest,
  pointer: MemoryPointer,
  known: ReadonlySet<string>,
): Promise<AdmissionOutcome | undefined> {
  const after = foldMemoryLedger(await request.store.list());
  const own = after.active.findIndex((record) => record.pointer.id === pointer.id);
  const arrivals = peersOf({ ...after, active: after.active.slice(0, Math.max(own, 0)) }, pointer, known);
  if (arrivals.length === 0) return undefined;

  const decision = await decide(request, pointer, after, arrivals);
  if (decision.kind === 'admit') {
    await supersede(request, pointer, decision.opposed);
    return undefined;
  }
  const existingId = decision.existing.pointer.id;
  await request.store.append({
    type: 'memory-evicted',
    at: request.now(),
    goalId: request.goalId,
    memoryId: pointer.id,
    reason: 'contradicted',
    supersededBy: existingId,
  });
  return hold(request, pointer, after, decision);
}

async function recordConflict(
  request: AdmissionRequest,
  candidate: MemoryPointer,
  existingId: string,
  resolution: MemoryConflict['resolution'],
  reason: string,
): Promise<void> {
  await request.store.append({
    type: 'memory-conflict',
    at: request.now(),
    goalId: request.goalId,
    candidate,
    existingId,
    resolution,
    reason,
  });
}

function isTrusted(record: MemoryRecord): boolean {
  return record.pointer.provenance === 'trusted';
}
