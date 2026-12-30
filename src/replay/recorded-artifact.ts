/**
 * The artifact a recorded answer carried. The log holds an artifact only in the
 * report that delivered it, so an attempt that was sent back gets a stand-in.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { Artifact } from '../contract/report.js';
import type { RecordedInputs } from './recorded-inputs.js';

/** The events that end an attempt: its report, or the turn that sent it back. */
const ATTEMPT_ENDS: ReadonlySet<FactoryEvent['type']> = new Set<FactoryEvent['type']>([
  'produced',
  'step',
  'repair-applied',
  'tier-escalated',
  'blocked',
  'emitted',
]);

/** The artifact whose checks and verdicts `after` begins with. */
export function recordedArtifact(goal: Goal, after: FactoryEvent[], inputs: RecordedInputs): Artifact {
  const end = after.findIndex((e) => ATTEMPT_ENDS.has(e.type));
  const ending = after[end];
  if (ending?.type === 'emitted' && ending.report.blockers.length === 0 && ending.report.artifact !== null) {
    inputs.standIns.delete('artifact');
    return ending.report.artifact;
  }
  inputs.standIns.add('artifact');
  return standInArtifact(goal, end === -1 ? after : after.slice(0, end));
}

/**
 * A stand-in with the two properties the engine's rules read off an artifact:
 * whether it is a refusal, and whether it is a set of files to classify for risk.
 */
function standInArtifact(goal: Goal, evaluation: FactoryEvent[]): Artifact {
  const refused = evaluation.some(
    (e) => e.type === 'deterministic-checked' && e.verdict.failureSignature === 'delivery-refusal',
  );
  if (refused) return { kind: 'text', text: 'I cannot deliver: stand-in for a recorded refusal.' };
  if (evaluation.some((e) => e.type === 'risk-classified')) {
    const paths = goal.scope.length > 0 ? goal.scope : ['stand-in'];
    return { kind: 'files', files: paths.map((path) => ({ path, content: '' })) };
  }
  return { kind: 'text', text: 'Stand-in for an attempt the recording sent back.' };
}
