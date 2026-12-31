/**
 * The web app's import boundary into the factory and the control plane
 * (ADR-050). The browser runs the same goal-tree and cost projections the CLI
 * and server run, so a live tree is folded client-side from the event stream.
 * Everything here is pure: type imports, or projections with no Node deps.
 */

export type { FactoryEvent } from '../../../src/contract/events.js';
export type { Goal } from '../../../src/contract/goal.js';
export { projectGoalTree, type GoalState, type GoalTreeNode } from '../../../src/eventlog/goal-tree.js';
export { costSummary, type UsageTotals } from '../../../src/eventlog/projections.js';
export { readHunks, type DiffLine, type Hunk } from '../../../src/library/unified-diff.js';
export type { AppType } from '../../server/src/api/app.js';
export type { JobStatus, JobView as Job } from '../../server/src/read-model/job-view.js';
export type { WireEvent } from '../../server/src/events/wire-event.js';
export type { JobArtifacts } from '../../server/src/read-model/artifacts/job-artifacts.js';
export type { GoalTypeRecord } from '../../../src/eventlog/goal-runs.js';
export { ANY_REPO, type WorkerRecord } from '../../../src/contract/jobs.js';
export type Fleet = ReturnType<typeof import('../../server/src/api/fleet-routes.js').fleetView>;
