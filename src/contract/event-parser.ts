import type { FactoryEvent } from './events.js';
import { KNOWLEDGE_CATEGORIES } from './knowledge.js';

type JsonObject = Record<string, unknown>;
type EventEnvelope = JsonObject & { type: FactoryEvent['type']; at: number; goalId: string };

const EVENT_TYPES = new Set([
  'goal-received',
  'gate-checked',
  'decided',
  'child-spawned',
  'deterministic-checked',
  'judge-verdict',
  'repair-applied',
  'tier-escalated',
  'blocked',
  'memory-written',
  'memory-reinforced',
  'emitted',
  'budget-exhausted',
  'risk-classified',
  'gate-decision',
  'parked',
  'resumed',
  'pattern-consulted',
  'pattern-recorded',
  'pattern-trust-signed',
  'tool-call',
  'step',
  'script-ran',
  'capture-ran',
  'worktree-created',
  'worktree-collected',
  'worktree-preserved',
  'worktree-reaped',
  'files-touched',
  'scope-escaped',
  'partial-delivered',
  'produced',
  'ceiling-reached',
  'transport-retry',
  'malformation-reprompt',
  'context-evicted',
  'dependency-degraded',
  'knowledge-written',
  'knowledge-facts-written',
  'knowledge-checked',
  'golden-candidate',
  'golden-label',
  'branch-pushed',
  'pr-opened',
  'pr-standing-changed',
  'pr-revision-queued',
  'pr-directed',
  'pr-concluded',
  'review-item-answered',
  'blocker-routed',
  'round-started',
  'round-assessed',
  'criterion-amended',
  'criterion-overruled',
  'review-manifest',
  'diff-recorded',
  'asset-acquired',
  'fact-grounded',
  'fact-checked',
  'memory-conflict',
  'memory-evicted',
  'proposal-filed',
  'proposal-updated',
  'proposal-decided',
  'signal-received',
  'merge-observed',
  'repo-status-changed',
] satisfies FactoryEvent['type'][]);

const TIERS = new Set(['low', 'mid', 'high']);
const RISK_CLASSES = new Set(['low', 'medium', 'high']);
const BRIEF_RESOLUTIONS = new Set(['deny', 'park', 'bounce', 'answered']);
const GATE_RESOLUTIONS = new Set(['granted', 'denied']);
const PATTERN_STATUSES = new Set(['none', 'provisional', 'trusted']);
const FACT_CHECK_OUTCOMES = new Set(['unchanged', 'still-cited', 'changed', 'unreachable']);
const TRUST_STATUSES = new Set(['provisional', 'trusted']);
const OUTCOMES = new Set(['success', 'failure']);
const TOOL_OUTCOMES = new Set(['ran', 'refused']);
const STEP_OUTPUT_KINDS = new Set(['tool-calls', 'artifact']);
const BUDGET_DIMENSIONS = new Set(['attempts', 'tokens', 'toolCalls', 'wallClockMs', 'comprehension']);
const KNOWLEDGE_CATEGORY_SET: ReadonlySet<string> = new Set(KNOWLEDGE_CATEGORIES);
const KNOWLEDGE_CHECK_OUTCOMES = new Set(['fresh', 'stale-validated', 'invalid']);
const CHECKPOINTS = new Set(['decide', 'split', 'integrate']);
const ROUND_OUTCOMES = new Set(['done', 'continue', 'halt-no-progress', 'halt-max-rounds', 'halt-ceiling', 'halt-deadline']);
const LABEL_OUTCOMES = new Set(['merged', 'rejected', 'confirmed', 'refuted']);
const CONFLICT_RESOLUTIONS = new Set(['superseded', 'kept-existing', 'escalated']);
const EVICTION_REASONS = new Set(['contradicted', 'consolidated', 'decayed']);
const PROPOSAL_DECISIONS = new Set(['approved', 'rejected']);
const PROPOSAL_SOURCES = new Set(['finding', 'signal', 'backlog']);
const JOB_KINDS = new Set(['product', 'improvement', 'maintenance']);
const PR_STANDINGS = new Set(['settling', 'revising', 'ready', 'stuck', 'stopped']);
const PR_ACTIONS = new Set(['stop', 'resume']);
const PR_CONCLUSIONS = new Set(['merged', 'closed', 'reverted']);
const ITEM_OUTCOMES = new Set(['done', 'answered', 'declined', 'out-of-scope']);
const REPO_STATUSES = new Set(['enabled', 'disabled', 'revoked']);

export function parseFactoryEvent(value: unknown): FactoryEvent | null {
  const event = baseEvent(value);
  if (event === null) return null;
  return EVENT_VALIDATORS[event['type']](event) ? asFactoryEvent(event) : null;
}

type EventValidator = (event: JsonObject) => boolean;

const EVENT_VALIDATORS = {
  'goal-received': (event) => hasObject(event, 'goal'),
  'gate-checked': (event) =>
    hasBoolean(event, 'ok') &&
    hasStringArray(event, 'missing') &&
    (event['skipped'] === undefined || hasStringArray(event, 'skipped')),
  decided: (event) => hasObject(event, 'decision') && hasOptionalObject(event, 'usage'),
  'child-spawned': (event) => hasString(event, 'childId') && hasString(event, 'childType') && hasStringArray(event, 'dependsOn'),
  'deterministic-checked': (event) => hasObject(event, 'verdict'),
  'judge-verdict': (event) =>
    hasString(event, 'judgeType') &&
    hasObject(event, 'verdict') &&
    hasSetValue(event, 'tier', TIERS) &&
    hasOptionalObject(event, 'usage') &&
    (event['proposal'] === undefined || Array.isArray(event['proposal'])),
  'repair-applied': (event) => hasStringArray(event, 'prescriptions') && hasOptionalObject(event, 'usage'),
  'tier-escalated': (event) => hasSetValue(event, 'from', TIERS) && hasSetValue(event, 'to', TIERS),
  blocked: (event) => hasObject(event, 'brief') && hasSetValue(event, 'resolution', BRIEF_RESOLUTIONS),
  'memory-written': (event) => hasObject(event, 'pointer'),
  'memory-reinforced': (event) => hasString(event, 'memoryId') && hasSetValue(event, 'outcome', OUTCOMES),
  emitted: (event) => hasObject(event, 'report'),
  'budget-exhausted': (event) => hasSetValue(event, 'dimension', BUDGET_DIMENSIONS),
  'risk-classified': (event) => hasSetValue(event, 'risk', RISK_CLASSES),
  'gate-decision': (event) => hasSetValue(event, 'resolution', GATE_RESOLUTIONS),
  parked: (event) => hasObject(event, 'brief') && hasFiniteNumber(event, 'ttlMs'),
  resumed: (event) => hasString(event, 'answer'),
  'pattern-consulted': (event) =>
    hasString(event, 'shape') && hasSetValue(event, 'status', PATTERN_STATUSES) && hasOptionalString(event, 'pattern'),
  'pattern-recorded': (event) => hasString(event, 'shape') && hasSetValue(event, 'outcome', OUTCOMES),
  'pattern-trust-signed': (event) =>
    hasString(event, 'shape') &&
    hasSetValue(event, 'from', TRUST_STATUSES) &&
    hasSetValue(event, 'to', TRUST_STATUSES) &&
    hasString(event, 'signer') &&
    hasString(event, 'rationale'),
  'tool-call': (event) =>
    hasString(event, 'tool') &&
    hasString(event, 'callId') &&
    hasSetValue(event, 'outcome', TOOL_OUTCOMES) &&
    hasOptionalString(event, 'reason') &&
    hasOptionalObject(event, 'args') &&
    hasOptionalObject(event, 'usage'),
  step: (event) =>
    hasFiniteNumber(event, 'index') &&
    hasSetValue(event, 'outputKind', STEP_OUTPUT_KINDS) &&
    hasOptionalObject(event, 'usage'),
  'script-ran': (event) =>
    hasString(event, 'command') &&
    hasNullableNumber(event, 'exitStatus') &&
    hasFiniteNumber(event, 'durationMs') &&
    hasString(event, 'outputRef'),
  'capture-ran': (event) =>
    hasString(event, 'captureName') &&
    hasString(event, 'kind') &&
    hasBoolean(event, 'ok') &&
    hasFiniteNumber(event, 'durationMs') &&
    hasOptionalString(event, 'outputRef'),
  'worktree-created': (event) => hasString(event, 'treeId') && hasString(event, 'branch') && hasString(event, 'path'),
  'worktree-collected': (event) => hasString(event, 'treeId') && hasString(event, 'branch') && hasStringArray(event, 'commits'),
  'worktree-preserved': (event) =>
    hasString(event, 'treeId') &&
    hasString(event, 'branch') &&
    hasString(event, 'path') &&
    hasString(event, 'reason'),
  'worktree-reaped': (event) =>
    hasString(event, 'path') && hasOptionalString(event, 'branch') && hasString(event, 'reason'),
  'files-touched': (event) => hasStringArray(event, 'scope') && hasTouchedFiles(event),
  'scope-escaped': (event) =>
    (event['source'] === 'run_command' || event['source'] === 'round-commit') &&
    hasStringArray(event, 'scope') &&
    hasStringArray(event, 'paths'),
  'partial-delivered': (event) => hasBlockedModules(event),
  produced: (event) => hasObject(event, 'usage'),
  'ceiling-reached': (event) => hasFiniteNumber(event, 'spentUsd') && hasFiniteNumber(event, 'ceilingUsd'),
  'transport-retry': hasDetail,
  'malformation-reprompt': hasDetail,
  'context-evicted': hasDetail,
  'dependency-degraded': (event) => hasString(event, 'dependency') && hasString(event, 'blocker'),
  'knowledge-written': (event) => hasObject(event, 'artifact'),
  'knowledge-facts-written': (event) => hasObject(event, 'facts'),
  'knowledge-checked': (event) =>
    hasString(event, 'repoRoot') &&
    hasOptionalString(event, 'repo') &&
    hasSetValue(event, 'category', KNOWLEDGE_CATEGORY_SET) &&
    hasString(event, 'sha') &&
    hasSetValue(event, 'outcome', KNOWLEDGE_CHECK_OUTCOMES) &&
    hasOptionalSetValue(event, 'checkpoint', CHECKPOINTS),
  'golden-candidate': (event) =>
    hasString(event, 'judgeType') &&
    hasString(event, 'artifactDigest') &&
    hasString(event, 'rubricDigest') &&
    hasBoolean(event, 'verdictPass') &&
    hasSetValue(event, 'tier', TIERS) &&
    hasOptionalString(event, 'model'),
  'golden-label': (event) =>
    hasSetValue(event, 'outcome', LABEL_OUTCOMES) &&
    hasString(event, 'source') &&
    hasOptionalString(event, 'note'),
  'branch-pushed': (event) => hasString(event, 'treeId') && hasString(event, 'branch') && hasString(event, 'remote'),
  'pr-opened': (event) => hasString(event, 'treeId') && hasString(event, 'branch') && hasString(event, 'url'),
  'pr-standing-changed': (event) =>
    hasString(event, 'url') && hasSetValue(event, 'standing', PR_STANDINGS) && hasString(event, 'reason') && hasString(event, 'headSha'),
  'pr-revision-queued': (event) =>
    hasString(event, 'url') &&
    hasString(event, 'jobId') &&
    hasFiniteNumber(event, 'round') &&
    hasStringArray(event, 'items') &&
    hasString(event, 'headSha'),
  'pr-directed': (event) =>
    hasString(event, 'url') &&
    hasSetValue(event, 'action', PR_ACTIONS) &&
    hasString(event, 'by') &&
    hasOptionalFiniteNumber(event, 'allowUsd'),
  'pr-concluded': (event) =>
    hasString(event, 'url') &&
    hasSetValue(event, 'conclusion', PR_CONCLUSIONS) &&
    hasOptionalString(event, 'by') &&
    hasOptionalString(event, 'sha') &&
    hasOptionalString(event, 'reason'),
  'review-item-answered': (event) =>
    hasString(event, 'url') &&
    hasString(event, 'item') &&
    hasSetValue(event, 'outcome', ITEM_OUTCOMES) &&
    hasString(event, 'text') &&
    hasOptionalString(event, 'sha') &&
    hasOptionalFiniteNumber(event, 'replyId'),
  'blocker-routed': (event) => hasString(event, 'blocker') && hasString(event, 'commissionId'),
  'round-started': (event) =>
    hasFiniteNumber(event, 'round') &&
    hasFiniteNumber(event, 'spentUsd') &&
    hasFiniteNumber(event, 'roundWallClockMs'),
  'round-assessed': (event) =>
    hasFiniteNumber(event, 'round') &&
    hasFiniteNumber(event, 'passingCount') &&
    hasFiniteNumber(event, 'criteriaTotal') &&
    hasObject(event, 'judgeVerdict') &&
    hasSetValue(event, 'outcome', ROUND_OUTCOMES) &&
    hasStringArray(event, 'diffDigest'),
  'criterion-amended': (event) =>
    hasString(event, 'criterionId') && hasString(event, 'from') && hasString(event, 'to') && hasString(event, 'evidence'),
  'criterion-overruled': (event) => hasString(event, 'criterionId') && hasString(event, 'claim') && hasString(event, 'item'),
  'review-manifest': (event) => hasString(event, 'treeId') && hasReviewManifest(event),
  'diff-recorded': (event) => hasString(event, 'treeId') && hasChangeDiff(event),
  'asset-acquired': (event) => hasAsset(event),
  'fact-grounded': (event) => hasExternalFact(event),
  'fact-checked': (event) =>
    hasString(event, 'factId') && hasSetValue(event, 'outcome', FACT_CHECK_OUTCOMES) && hasString(event, 'detail'),
  'memory-conflict': (event) =>
    hasObject(event, 'candidate') &&
    hasString(event, 'existingId') &&
    hasSetValue(event, 'resolution', CONFLICT_RESOLUTIONS) &&
    hasString(event, 'reason') &&
    hasOptionalString(event, 'decidedBy'),
  'memory-evicted': (event) =>
    hasString(event, 'memoryId') &&
    hasSetValue(event, 'reason', EVICTION_REASONS) &&
    hasOptionalString(event, 'supersededBy'),
  'proposal-filed': (event) => hasProposal(event) && hasOptionalString(event, 'reason'),
  'proposal-updated': (event) => hasProposal(event) && hasString(event, 'reason'),
  'proposal-decided': (event) =>
    hasString(event, 'proposalId') &&
    hasSetValue(event, 'decision', PROPOSAL_DECISIONS) &&
    hasString(event, 'by') &&
    hasOptionalString(event, 'reason') &&
    hasOptionalString(event, 'jobId'),
  'signal-received': (event) => hasString(event, 'channel') && hasString(event, 'signalId') && hasString(event, 'summary'),
  'merge-observed': (event) =>
    hasString(event, 'repo') &&
    hasString(event, 'sha') &&
    hasStringArray(event, 'paths') &&
    hasStringArray(event, 'categories') &&
    (event['categories'] as string[]).every((c) => KNOWLEDGE_CATEGORY_SET.has(c)),
  'repo-status-changed': (event) =>
    hasString(event, 'repo') && hasSetValue(event, 'status', REPO_STATUSES) && hasString(event, 'actor'),
} satisfies Record<FactoryEvent['type'], EventValidator>;

function hasDetail(event: JsonObject): boolean {
  return hasString(event, 'detail');
}

/** Validate `files: { path: string; inScope: boolean }[]` on a files-touched event. */
function hasTouchedFiles(event: JsonObject): boolean {
  const files = event['files'];
  return (
    Array.isArray(files) &&
    files.every(
      (f) =>
        isObject(f) &&
        typeof (f as JsonObject)['path'] === 'string' &&
        typeof (f as JsonObject)['inScope'] === 'boolean',
    )
  );
}

/** Validate `blockedModules: { goalId, title, blocker }[]` on a partial-delivered event. */
function hasBlockedModules(event: JsonObject): boolean {
  const modules = event['blockedModules'];
  return (
    Array.isArray(modules) &&
    modules.every(
      (m) =>
        isObject(m) &&
        typeof (m as JsonObject)['goalId'] === 'string' &&
        typeof (m as JsonObject)['title'] === 'string' &&
        typeof (m as JsonObject)['blocker'] === 'string',
    )
  );
}

function hasReviewManifest(event: JsonObject): boolean {
  const m = event['manifest'];
  return (
    isObject(m) &&
    hasStringArray(m, 'scope') &&
    hasBoolean(m, 'scopeConforms') &&
    Array.isArray(m['files']) &&
    Array.isArray(m['symbols']) &&
    hasStringArray(m, 'contracts') &&
    hasObject(m, 'tests')
  );
}

function hasChangeDiff(event: JsonObject): boolean {
  const d = event['diff'];
  return (
    isObject(d) &&
    hasFiniteNumber(d, 'total') &&
    Array.isArray(d['files']) &&
    d['files'].every((f) => isObject(f) && hasString(f, 'path') && hasOptionalString(f, 'patch') && hasOptionalString(f, 'omitted'))
  );
}

function hasAsset(event: JsonObject): boolean {
  const a = event['asset'];
  return (
    isObject(a) &&
    hasString(a, 'url') &&
    hasString(a, 'path') &&
    hasString(a, 'sha256') &&
    hasFiniteNumber(a, 'bytes') &&
    hasString(a, 'contentType')
  );
}

function hasExternalFact(event: JsonObject): boolean {
  const f = event['fact'];
  if (!isObject(f) || !hasString(f, 'id') || !hasString(f, 'claim') || !hasString(f, 'value')) return false;
  const source = f['source'];
  return isObject(source) && hasString(source, 'url') && hasString(source, 'sha256') && hasFiniteNumber(source, 'retrievedAt');
}

function hasProposal(event: JsonObject): boolean {
  const p = event['proposal'];
  return (
    isObject(p) &&
    hasString(p, 'id') &&
    hasSetValue(p, 'source', PROPOSAL_SOURCES) &&
    hasString(p, 'title') &&
    (p['repo'] === null || hasString(p, 'repo')) &&
    hasOptionalString(p, 'repoId') &&
    hasObject(p, 'commission') &&
    hasString(p, 'rationale') &&
    hasStringArray(p, 'evidence') &&
    hasOptionalString(p, 'orgId') &&
    hasOptionalSetValue(p, 'jobKind', JOB_KINDS) &&
    hasOptionalString(p, 'dedupeKey') &&
    hasOptionalString(p, 'evidenceDigest')
  );
}

function baseEvent(value: unknown): EventEnvelope | null {
  if (!isObject(value)) return null;
  if (!hasSetValue(value, 'type', EVENT_TYPES)) return null;
  if (!hasFiniteNumber(value, 'at')) return null;
  if (!hasString(value, 'goalId')) return null;
  return value as EventEnvelope;
}

function asFactoryEvent(event: JsonObject): FactoryEvent {
  return event as unknown as FactoryEvent;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasObject(value: JsonObject, key: string): boolean {
  return isObject(value[key]);
}

function hasOptionalObject(value: JsonObject, key: string): boolean {
  return value[key] === undefined || isObject(value[key]);
}

function hasString(value: JsonObject, key: string): boolean {
  return typeof value[key] === 'string';
}

function hasOptionalString(value: JsonObject, key: string): boolean {
  return value[key] === undefined || typeof value[key] === 'string';
}

function hasBoolean(value: JsonObject, key: string): boolean {
  return typeof value[key] === 'boolean';
}

function hasOptionalFiniteNumber(value: JsonObject, key: string): boolean {
  return value[key] === undefined || hasFiniteNumber(value, key);
}

function hasFiniteNumber(value: JsonObject, key: string): boolean {
  return typeof value[key] === 'number' && Number.isFinite(value[key]);
}

function hasNullableNumber(value: JsonObject, key: string): boolean {
  return value[key] === null || hasFiniteNumber(value, key);
}

function hasStringArray(value: JsonObject, key: string): boolean {
  return Array.isArray(value[key]) && value[key].every((entry) => typeof entry === 'string');
}

function hasSetValue(value: JsonObject, key: string, allowed: ReadonlySet<string>): boolean {
  const candidate = value[key];
  return typeof candidate === 'string' && allowed.has(candidate);
}

function hasOptionalSetValue(value: JsonObject, key: string, allowed: ReadonlySet<string>): boolean {
  return value[key] === undefined || hasSetValue(value, key, allowed);
}
