/**
 * What went wrong in a run, as text an improvement goal can reason from.
 *
 * `improve-factory` decides its split in one call that can read nothing but its
 * own commission, so the part of the event log that explains the run's blockers
 * travels in the commission.
 */

import type { EventStore, FactoryEvent } from '../contract/events.js';
import { describeEvent } from '../eventlog/render.js';

const MAX_LINES = 60;
const MAX_LINE_CHARS = 400;

/**
 * The failures the tree rooted at `rootId` logged, oldest first, one per line
 * as `<goal>: <event>`. Bounded: a long run keeps its last lines, which are
 * the ones nearest the blockers.
 */
export async function runEvidence(store: EventStore, rootId: string): Promise<string> {
  const events = await store.list();
  const lines = events
    .filter((e) => (e.goalId === rootId || e.goalId.startsWith(`${rootId}/`)) && isFailure(e))
    .map((e) => clip(`${e.goalId}: ${describeEvent(e) ?? e.type}`));
  const distinct = [...new Set(lines)];
  const dropped = distinct.length - MAX_LINES;
  return dropped > 0 ? [`(${dropped} earlier failures left out)`, ...distinct.slice(-MAX_LINES)].join('\n') : distinct.join('\n');
}

function isFailure(e: FactoryEvent): boolean {
  switch (e.type) {
    case 'deterministic-checked':
    case 'judge-verdict':
      return !e.verdict.pass;
    case 'tool-call':
      return e.outcome === 'refused';
    case 'script-ran':
      return e.exitStatus !== 0;
    case 'capture-ran':
    case 'gate-checked':
      return !e.ok;
    case 'emitted':
      return e.report.blockers.length > 0;
    case 'blocked':
    case 'budget-exhausted':
    case 'ceiling-reached':
    case 'dependency-degraded':
    case 'malformation-reprompt':
    case 'scope-escaped':
      return true;
    default:
      return false;
  }
}

function clip(line: string): string {
  const flat = line.replace(/\s+/g, ' ');
  return flat.length > MAX_LINE_CHARS ? `${flat.slice(0, MAX_LINE_CHARS - 3)}...` : flat;
}
