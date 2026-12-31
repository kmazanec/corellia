/**
 * One trace line per factory event: a short kind, a sentence, and a tone that
 * picks the line's rule colour (the Plate legend: brass active, moss pass,
 * oxblood fail, teal human).
 */

import type { FactoryEvent } from '../factory';
import { usd } from './format';
import { dollars } from './money';
import { outcomeOf } from './pull-request-words';

export type Tone = 'active' | 'pass' | 'fail' | 'human' | 'tool' | 'quiet';

export interface Described {
  kind: string;
  text: string;
  tone: Tone;
}

const STANDING_TONES: Record<Extract<FactoryEvent, { type: 'pr-standing-changed' }>['standing'], Tone> = { ready: 'pass', stuck: 'fail', revising: 'active', settling: 'quiet', stopped: 'human' };

const spend = (u?: { costUsd?: number }): string => (u?.costUsd ? ` · ${usd(u.costUsd)}` : '');

/** `lengths` is how long the lists really are that `e` has only the start of, by their path in it. */
export function describeEvent(e: FactoryEvent, lengths: Record<string, number> = {}): Described {
  const lengthOf = (path: string, list: readonly unknown[]): number => lengths[path] ?? list.length;
  switch (e.type) {
    case 'goal-received':
      return { kind: 'received', text: `[${e.goal.type}] ${e.goal.title}`, tone: 'active' };
    case 'decided': {
      const d = e.decision;
      const text =
        d.kind === 'split'
          ? `split into ${lengthOf('decision.children', d.children)}: ${d.children.map((c) => c.title).join(' · ')}`
          : d.kind === 'block'
            ? `block — ${d.brief.question}`
            : 'satisfy here';
      return { kind: 'decided', text: text + spend(e.usage), tone: d.kind === 'block' ? 'human' : 'active' };
    }
    case 'child-spawned':
      return { kind: 'spawned', text: `${e.childType} ${e.childId}${e.dependsOn.length ? ` after ${e.dependsOn.join(', ')}` : ''}`, tone: 'quiet' };
    case 'tool-call': {
      const arg = e.args ? Object.values(e.args)[0] : undefined;
      const text = `${e.tool}${arg !== undefined ? ` ${arg}` : ''}${e.outcome === 'refused' ? ` — refused${e.reason ? `: ${e.reason}` : ''}` : ''}`;
      return { kind: 'tool', text, tone: e.outcome === 'refused' ? 'fail' : 'tool' };
    }
    case 'step':
      return { kind: 'step', text: `#${e.index} → ${e.outputKind}${spend(e.usage)}`, tone: 'quiet' };
    case 'produced':
      return { kind: 'produced', text: `artifact produced${spend(e.usage)}`, tone: 'active' };
    case 'deterministic-checked':
      return { kind: 'checked', text: verdictText(e.verdict), tone: e.verdict.pass ? 'pass' : 'fail' };
    case 'judge-verdict':
      return { kind: 'judged', text: `${e.judgeType} @${e.tier}: ${verdictText(e.verdict)}${spend(e.usage)}`, tone: e.verdict.pass ? 'pass' : 'fail' };
    case 'repair-applied':
      return { kind: 'repair', text: e.prescriptions.join(' · ') || 'repair applied', tone: 'active' };
    case 'tier-escalated':
      return { kind: 'escalated', text: `${e.from} → ${e.to}`, tone: 'active' };
    case 'emitted': {
      const b = e.report.blockers;
      return { kind: 'emitted', text: b.length ? `with ${lengthOf('report.blockers', b)} blocker(s): ${b.join(' · ')}` : 'clean', tone: b.length ? 'fail' : 'pass' };
    }
    case 'blocked':
      return { kind: `blocked·${e.resolution}`, text: e.brief.question, tone: e.resolution === 'park' || e.resolution === 'answered' ? 'human' : 'fail' };
    case 'parked':
      return { kind: 'parked', text: `awaiting operator — ${e.brief.question}`, tone: 'human' };
    case 'resumed':
      return { kind: 'resumed', text: `answered: ${e.answer}`, tone: 'human' };
    case 'budget-exhausted':
      return e.dimension === 'comprehension'
        ? { kind: 'mapping', text: 'stopped: its share of the budget is spent', tone: 'quiet' }
        : { kind: 'budget', text: `${e.dimension} exhausted`, tone: 'fail' };
    case 'ceiling-reached':
      return { kind: 'ceiling', text: `${usd(e.spentUsd)} of ${usd(e.ceilingUsd)}`, tone: 'fail' };
    case 'script-ran':
      return { kind: 'script', text: `${e.command} → ${e.exitStatus ?? 'killed'} (${e.durationMs}ms)`, tone: e.exitStatus === 0 ? 'pass' : 'fail' };
    case 'capture-ran':
      return { kind: 'capture', text: `${e.captureName} (${e.kind})`, tone: e.ok ? 'pass' : 'fail' };
    case 'worktree-created':
      return { kind: 'worktree', text: `${e.branch} at ${e.path}`, tone: 'quiet' };
    case 'worktree-collected':
      return { kind: 'collected', text: `${e.branch} · ${lengthOf('commits', e.commits)} commit(s)`, tone: 'pass' };
    case 'worktree-preserved':
      return { kind: 'preserved', text: `${e.branch} — ${e.reason}`, tone: 'fail' };
    case 'branch-pushed':
      return { kind: 'pushed', text: `${e.branch} → ${e.remote}`, tone: 'pass' };
    case 'pr-opened':
      return { kind: 'pr', text: e.url, tone: 'pass' };
    case 'pr-standing-changed':
      return { kind: `pr·${e.standing}`, text: e.reason, tone: STANDING_TONES[e.standing] };
    case 'pr-revision-queued':
      return { kind: 'pr·revision', text: `revision ${e.round} is queued as job ${e.jobId}, with ${lengthOf('items', e.items)} thing(s) to deal with`, tone: 'active' };
    case 'pr-directed':
      return { kind: `pr·${e.action}`, text: e.action === 'stop' ? `${e.by} told the factory to leave it alone` : `${e.by} told the factory to go on${e.allowUsd === undefined ? '' : `, with ${dollars(e.allowUsd)} more to spend`}`, tone: 'human' };
    case 'pr-concluded':
      return { kind: `pr·${e.conclusion}`, text: `${e.url}${e.by === undefined ? '' : ` by ${e.by}`}${e.reason === undefined ? '' : ` — ${e.reason}`}`, tone: e.conclusion === 'merged' ? 'pass' : e.conclusion === 'reverted' ? 'fail' : 'human' };
    case 'review-item-answered':
      return { kind: `answer·${outcomeOf(e, true).label.toLowerCase()}`, text: e.text, tone: e.outcome === 'done' || e.outcome === 'answered' ? 'pass' : 'quiet' };
    case 'scope-escaped':
      return { kind: 'scope', text: `${e.source} wrote outside scope: ${e.paths.join(', ')}`, tone: 'fail' };
    case 'partial-delivered':
      return { kind: 'partial', text: `${lengthOf('blockedModules', e.blockedModules)} module(s) held back`, tone: 'fail' };
    case 'transport-retry':
    case 'malformation-reprompt':
    case 'context-evicted':
      return { kind: e.type.split('-')[0]!, text: e.detail, tone: 'quiet' };
    case 'memory-written':
      return { kind: 'memory', text: e.pointer.content, tone: 'quiet' };
    case 'gate-checked':
      return { kind: 'mapping', text: mappingText(e), tone: e.ok ? 'quiet' : 'active' };
    case 'knowledge-written':
      return { kind: 'knowledge', text: `${e.artifact.category} artifact`, tone: 'quiet' };
    case 'knowledge-facts-written':
      return { kind: 'knowledge', text: `${e.facts.region}: ${lengthOf('facts.facts', e.facts.facts)} fact(s)`, tone: 'quiet' };
    case 'knowledge-checked':
      return { kind: 'knowledge', text: `${e.category} ${e.outcome === 'invalid' ? 'is out of date' : 'still holds'}`, tone: 'quiet' };
    case 'round-started':
      return { kind: 'round', text: `round ${e.round} · spent ${usd(e.spentUsd)}`, tone: 'active' };
    case 'criterion-amended':
      return { kind: 'criterion', text: `${e.criterionId}: “${e.from}” → “${e.to}”`, tone: 'active' };
    case 'review-manifest':
      return {
        kind: 'manifest',
        text: `${lengthOf('manifest.files', e.manifest.files)} file(s) · tests +${e.manifest.tests.casesAdded}/-${e.manifest.tests.casesRemoved}`,
        tone: e.manifest.scopeConforms ? 'pass' : 'fail',
      };
    case 'diff-recorded':
      return { kind: 'diff', text: `the lines changed in ${e.diff.total} file(s)`, tone: 'quiet' };
    case 'asset-acquired':
      return { kind: 'asset', text: `${e.asset.path} ← ${e.asset.url}`, tone: 'tool' };
    case 'fact-grounded':
      return { kind: 'fact', text: `${e.fact.claim} (${e.fact.source.url})`, tone: 'pass' };
    case 'fact-checked':
      return { kind: 'fact check', text: `${e.factId}: ${e.outcome}`, tone: e.outcome === 'changed' ? 'fail' : 'quiet' };
    case 'memory-conflict':
      return { kind: 'conflict', text: `${e.candidate.id} vs ${e.existingId} — ${e.resolution}`, tone: e.resolution === 'escalated' ? 'human' : 'quiet' };
    case 'memory-evicted':
      return { kind: 'forgot', text: `${e.memoryId} (${e.reason})`, tone: 'quiet' };
    case 'proposal-filed':
      return { kind: 'proposal', text: `${e.proposal.title} — ${e.proposal.rationale}`, tone: 'human' };
    case 'proposal-decided':
      return { kind: e.decision, text: `${e.proposalId} by ${e.by}${e.reason ? ` — ${e.reason}` : ''}`, tone: 'human' };
    case 'signal-received':
      return { kind: 'signal', text: `${e.channel}: ${e.summary}`, tone: 'active' };
    case 'merge-observed':
      return { kind: 'merge', text: `${e.repo}@${e.sha.slice(0, 8)}${e.categories.length ? ` refreshes ${e.categories.join(', ')}` : ''}`, tone: 'quiet' };
    case 'repo-status-changed':
      return { kind: `repo·${e.status}`, text: `${e.repo} by ${e.actor}`, tone: e.status === 'revoked' ? 'fail' : 'human' };
    default:
      return { kind: e.type, text: '', tone: 'quiet' };
  }
}

/** What the tree learns about the repo before the work, and what it has no budget to learn. */
function mappingText({ ok, missing, skipped = [] }: { ok: boolean; missing: string[]; skipped?: string[] }): string {
  if (ok) return 'what the work needs to know about the repo is on file';
  const mapping = missing.filter((label) => !skipped.includes(label));
  return [
    ...(mapping.length ? [`mapping the repo first: ${mapping.join(', ')}`] : []),
    ...(skipped.length ? [`no budget to map: ${skipped.join(', ')}`] : []),
  ].join(' · ');
}

function verdictText(v: { pass: boolean; findings: { title: string; gating: boolean }[] }): string {
  const gating = v.findings.filter((f) => f.gating);
  if (v.pass) return v.findings.length ? `pass · ${v.findings.length} advisory` : 'pass';
  return `fail · ${gating.map((f) => f.title).join(' · ') || 'no findings given'}`;
}
