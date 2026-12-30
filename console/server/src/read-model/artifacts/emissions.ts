/**
 * What each goal handed up: its artifact's outline and the remarks beside it.
 * Bodies are not included; {@link emittedBody} serves one at a time.
 */

import { projectGoalTree, type FactoryEvent, type GoalState, type GoalTreeNode } from '../../factory.js';
import { capLine, capLines, capList, capText, type CappedList, type CappedText } from './capped.js';
import { reportOf, type ArtifactPayload, type ReportPayload } from './payloads.js';

const MAX_GOALS = 500;
const MAX_FILES = 200;
/** The most of one body a response carries. */
export const MAX_BODY_BYTES = 256 * 1024;

export type ArtifactOutline =
  | { kind: 'text'; bytes: number }
  | { kind: 'files'; files: CappedList<{ path: string; bytes: number }> }
  /** The goal emitted no artifact, or an empty one; `reason` says why when the producer knew. */
  | { kind: 'none'; reason: string | null };

export interface Emission {
  goalId: string;
  goalType: string;
  title: string;
  state: GoalState;
  emittedAt: number;
  artifact: ArtifactOutline;
  proof: string[];
  blockers: string[];
  findings: string[];
  lessons: string[];
  learned: string;
}

interface Emitted {
  at: number;
  report: ReportPayload;
}

/** The latest emission of every goal that has one, in tree order. */
export function emissions(events: readonly FactoryEvent[]): CappedList<Emission> {
  const latest = latestReports(events);
  const emitters = projectGoalTree(events).flatMap(withDescendants).filter((node) => latest.has(node.goalId));
  return capList(emitters, MAX_GOALS, (node) => emission(node, latest.get(node.goalId)!));
}

/** The body of what `goalId` emitted: its text, or the file at `path`. */
export function emittedBody(events: readonly FactoryEvent[], goalId: string, path: string | undefined): CappedText | null {
  const artifact = latestReports(events).get(goalId)?.report.artifact ?? null;
  if (artifact === null) return null;
  const body = artifact.kind === 'text' ? (path === undefined ? artifact.text : undefined) : artifact.files.find((f) => f.path === path)?.content;
  return body === undefined ? null : capText(body, MAX_BODY_BYTES);
}

/** Which goal {@link emittedBody} should be asked for each file: the last to emit it. */
export function carriers(events: readonly FactoryEvent[]): Map<string, string> {
  const inOrder = [...latestReports(events)].sort(([, a], [, b]) => a.at - b.at);
  return new Map(inOrder.flatMap(([goalId, { report }]) => filesOf(report.artifact).map((f) => [f.path, goalId] as const)));
}

function latestReports(events: readonly FactoryEvent[]): Map<string, Emitted> {
  const byGoal = new Map<string, Emitted>();
  for (const e of events) if (e.type === 'emitted') byGoal.set(e.goalId, { at: e.at, report: reportOf(e) });
  return byGoal;
}

function emission(node: GoalTreeNode, { at, report }: Emitted): Emission {
  return {
    goalId: node.goalId,
    goalType: node.goalType,
    title: capLine(node.title),
    state: node.state,
    emittedAt: at,
    artifact: outline(report.artifact),
    proof: capLines(report.proof),
    blockers: capLines(report.blockers),
    findings: capLines(report.findings),
    lessons: capLines(report.lessons),
    learned: capLine(report.learned),
  };
}

function outline(artifact: ArtifactPayload | null): ArtifactOutline {
  const files = filesOf(artifact);
  if (files.length > 0) return { kind: 'files', files: capList(files, MAX_FILES, (f) => ({ path: capLine(f.path), bytes: Buffer.byteLength(f.content) })) };
  if (artifact?.kind === 'text' && artifact.text !== '') return { kind: 'text', bytes: Buffer.byteLength(artifact.text) };
  return { kind: 'none', reason: artifact?.emptyDiagnosis?.reason ?? null };
}

function filesOf(artifact: ArtifactPayload | null): ArtifactPayload['files'] {
  return artifact?.kind === 'files' ? artifact.files : [];
}

function withDescendants(node: GoalTreeNode): GoalTreeNode[] {
  return [node, ...node.children.flatMap(withDescendants)];
}
