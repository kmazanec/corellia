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
export { costSummary, traceStats, type UsageTotals } from '../../../src/eventlog/projections.js';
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
export type { CaptureDef, DeclaredCaptures } from '../../../src/contract/capture.js';
export type { DeclaredScripts } from '../../../src/library/script-runner.js';
export { declaredScriptsProblem } from '../../../src/library/declared-scripts.js';
export { validateDeclaredCaptures } from '../../../src/library/capture-runner.js';
export { ANY_REPO, TERMINAL_JOB_STATES } from '../../../src/contract/jobs.js';
export { MemoryJobQueue } from '../../../src/substrate/memory-job-queue.js';
export { ensureJobSchema, PgWorkerLink } from '../../../src/substrate/pg-worker-link.js';
export { ensureControlPlaneSchema } from '../../../src/substrate/control-plane-schema.js';
export { readRepoSettings, type RepoSettings } from '../../../src/substrate/pg-repo-settings.js';
export { MODEL_PROVIDERS } from '../../../src/brains/model-env.js';
export { keyFault, type KeyFault } from '../../../src/brains/keyed-fetch.js';
export { modelKeyChoice, modelKeyProblem } from '../../../src/credentials/model-key.js';
export { readBillingStandings, type BillingStanding } from '../../../src/credentials/billing-standing.js';
export { capProblem, spendPeriod, withoutReservations, type OrgBudget, type SpendLine } from '../../../src/substrate/spend-caps.js';
export { readOrgBudgets } from '../../../src/substrate/pg-org-budgets.js';
export { toMicros, toUsd } from '../../../src/substrate/micro-dollars.js';
export { orgKeyContext } from '../../../src/credentials/sealed-store.js';
export { PgCredentialProvider } from '../../../src/credentials/pg-credential-provider.js';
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
export { appendEvent, PgEventStore } from '../../../src/substrate/pg-event-store.js';
