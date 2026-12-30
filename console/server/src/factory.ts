/**
 * The console's one import boundary into the factory (ADR-050).
 *
 * The console may depend on the factory; the factory never depends on the
 * console. Every factory symbol the console uses passes through this module,
 * so the coupling is listed in one place and can move to a published package
 * without touching the rest of the console.
 */

export type { FactoryEvent } from '../../../src/contract/events.js';
export type { Goal } from '../../../src/contract/goal.js';
export { parseFactoryEvent } from '../../../src/contract/event-parser.js';
export {
  projectGoalTree,
  type GoalState,
  type GoalTreeNode,
} from '../../../src/eventlog/goal-tree.js';
export {
  costSummary,
  projectKnowledge,
  traceStats,
  type ArtifactFreshness,
  type UsageTotals,
} from '../../../src/eventlog/projections.js';
export { goalRuns, recordByGoalType, type GoalRun, type GoalTypeRecord } from '../../../src/eventlog/goal-runs.js';
export { projectAssets, projectFacts } from '../../../src/eventlog/external-world.js';
export type { FactStanding } from '../../../src/contract/external-evidence.js';
export { parseAcceptanceCriteria } from '../../../src/library/acceptance-criteria.js';
export { externalNeedsProblem } from '../../../src/library/external-needs.js';
export type { ExternalNeeds } from '../../../src/contract/external-needs.js';
export { loadDotEnv } from '../../../src/env.js';
export type {
  ClaimedJob,
  EnqueueOptions,
  HoldReporter,
  JobBrief,
  JobCommandResult,
  JobHold,
  JobHoldReason,
  JobKind,
  JobQueue,
  JobRecord,
  JobState,
  WorkerLink,
  WorkerRecord,
} from '../../../src/contract/jobs.js';
export type { CredentialProvider, GitCredential, JobCredentials, ModelCredential, ModelKeySource } from '../../../src/contract/credentials.js';
export type { Proposal, ProposalDecision, ProposalSource } from '../../../src/contract/proposal.js';
export type { CommissionInput } from '../../../src/contract/brief.js';
export { ANY_REPO, TERMINAL_JOB_STATES } from '../../../src/contract/jobs.js';
export { MemoryJobQueue } from '../../../src/substrate/memory-job-queue.js';
export { ensureJobSchema, PgWorkerLink } from '../../../src/substrate/pg-worker-link.js';
export { ensureControlPlaneSchema } from '../../../src/substrate/control-plane-schema.js';
export { createSecretBox, secretBoxFromEnv, type SecretBox } from '../../../src/credentials/secret-box.js';
export {
  GITHUB_API,
  GitHubApiError,
  githubRequest,
  mintRepoToken,
  signAppJwt,
  type GitHubAppKey,
} from '../../../src/credentials/github-app.js';
export { sampleRun, type SampleOutcome } from '../../../src/dev/sample-run.js';
export { PgEventStore } from '../../../src/substrate/pg-event-store.js';
