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
export { criteriaHeldTo } from '../../../src/library/carried-criteria.js';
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
export { TRIAGE_ACTOR, type Proposal, type ProposalDecision, type ProposalSource } from '../../../src/contract/proposal.js';
export type { CommissionInput } from '../../../src/contract/brief.js';
export type { CaptureDef, DeclaredCaptures } from '../../../src/contract/capture.js';
export type { DeclaredScripts } from '../../../src/library/script-runner.js';
export { declaredScriptsProblem } from '../../../src/library/declared-scripts.js';
export { validateDeclaredCaptures } from '../../../src/library/capture-runner.js';
export type { KnowledgeArtifact, KnowledgeCategory } from '../../../src/contract/knowledge.js';
export { repoFields, type Candidate, type RepoRef } from '../../../src/triage/candidate.js';
export {
  approvalEvent,
  approvedCommission,
  refuseDecision,
  rejectionEvent,
  type CommissionEdits,
} from '../../../src/triage/decisions.js';
export { findingProposal, proposableFindings } from '../../../src/triage/finding-proposals.js';
export { driftedCategories, type ChangedPath } from '../../../src/triage/knowledge-drift.js';
export type { Place, ProposalRecord, Subject } from '../../../src/triage/proposal-records.js';
export { quotedText } from '../../../src/triage/quoted-evidence.js';
export { refreshProposal } from '../../../src/triage/refresh-proposal.js';
export { CI_KEY, failingCiProposal, issueKey, issueProposal } from '../../../src/triage/signal-proposals.js';
export {
  HOLD_EVERYTHING,
  HOUR_MS,
  mayStart,
  resolutionEvents,
  triage,
  triageEvents,
  withdrawalEvents,
  type Triage,
  type TriagePolicy,
} from '../../../src/triage/triage.js';
export { FACTORY_COMMENT_MARKER, isFactoryComment } from '../../../src/pull-requests/comment-marker.js';
export { findSecretValues, maskSecretValues } from '../../../src/library/secret-values.js';
export type { ItemOutcome, PrConclusion, PrStanding, PullRequestRef, ReviewItem, RevisePrSpec } from '../../../src/contract/pull-request.js';
export {
  conclude,
  criteriaOf,
  decide,
  lastDirection,
  MORE_IN_CONSOLE,
  nextRound,
  parsePullRequestUrl,
  projectPullRequests,
  REVERT_WINDOW_MS,
  revertsIn,
  revisionCommission,
  takesBack,
  withdrawnBecause,
  type CheckSnapshot,
  type Direction,
  type Feedback,
  type GoverningCriteria,
  type LandedCommit,
  type LoggedEvent,
  type PrDecision,
  type PullRequestRecord,
  type PullRequestSnapshot,
  type Revert,
  type RevisionJob,
  type RevisionTerms,
} from '../../../src/pull-requests/index.js';
export { debitedUsd, DEFAULT_SPEND_CEILING_USD } from '../../../src/engine/tree-spend.js';
export { digestOf } from '../../../src/triage/candidate.js';
export { ANY_REPO, TERMINAL_JOB_STATES } from '../../../src/contract/jobs.js';
export { MemoryJobQueue } from '../../../src/substrate/memory-job-queue.js';
export { ensureJobSchema } from '../../../src/substrate/job-schema.js';
export { insertJob } from '../../../src/substrate/pg-enqueue.js';
export { openPool } from '../../../src/substrate/pg-pool.js';
export { proposalChanges, readProposals, type ProposalFilter } from '../../../src/substrate/pg-proposal-log.js';
export { readPullRequests, type PullRequestFilter } from '../../../src/substrate/pg-pull-requests.js';
export { pgText } from '../../../src/substrate/pg-text.js';
export { PgWorkerLink } from '../../../src/substrate/pg-worker-link.js';
export { ensureControlPlaneSchema } from '../../../src/substrate/control-plane-schema.js';
export { removeRepo, type RepoRemoval } from '../../../src/substrate/pg-repo-removal.js';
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
  isRateLimited,
  mintRepoToken,
  signAppJwt,
  type GitHubAppKey,
} from '../../../src/credentials/github-app.js';
export { RepoTokens } from '../../../src/credentials/repo-tokens.js';
export { sampleRun, type SampleOutcome } from '../../../src/dev/sample-run.js';
export { appendEvent, PgEventStore } from '../../../src/substrate/pg-event-store.js';
