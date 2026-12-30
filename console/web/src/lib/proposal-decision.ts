/**
 * Deciding a proposal (ADR-055). A decision is made on the version a person read,
 * so this keeps three things apart: that version, what they typed over it, and
 * whatever the proposal has become since.
 */

import type { AcceptRequest, Proposal } from '../api/proposals';
import { count } from './format';
import { dollars, parseDollars, typed } from './money';
import { lines } from './rows';

const CEILING_MAX_USD = 1000;
const TITLE_MIN = 3;
const MINUTE = 60_000;

type Edits = NonNullable<AcceptRequest['edits']>;
export type Intent = NonNullable<Edits['intent']>;

/** The parts of the commission a person may change, as form fields hold them. */
export interface DecisionDraft {
  title: string;
  description: string;
  /** One a line. */
  constraints: string;
  /** Path prefixes, one a line. */
  scope: string;
  intent: Intent;
  ceiling: string;
  attempts: string;
  tokens: string;
  toolCalls: string;
  minutes: string;
}

export type DraftErrors = Partial<Record<keyof DecisionDraft, string>>;

/** Reading a repo again is a fixed errand: only what it may spend can be changed. */
export const isRefresh = ({ commission }: Proposal): boolean => commission.rootType === 'map-repo';

export function draftOf({ commission }: Proposal): DecisionDraft {
  const { spec, budget } = commission;
  return {
    title: commission.title,
    description: text(spec['description']),
    constraints: list(spec['constraints']).join('\n'),
    scope: commission.scope.join('\n'),
    intent: isIntent(commission['intent']) ? commission['intent'] : 'production',
    ceiling: typed(commission.spendCeilingUsd),
    attempts: String(budget.attempts),
    tokens: String(budget.tokens),
    toolCalls: String(budget.toolCalls),
    minutes: String(budget.wallClockMs / MINUTE),
  };
}

/** What the person changed, sent beside the revision they read; undefined when it is to run as proposed. */
export function editsOf(read: Proposal, draft: DecisionDraft): { edits: Edits | undefined } | { errors: DraftErrors } {
  const proposed = draftOf(read);
  const changed = (...fields: (keyof DecisionDraft)[]) => fields.some((field) => draft[field].trim() !== proposed[field].trim());
  const errors: DraftErrors = {};

  if (changed('title') && draft.title.trim().length < TITLE_MIN) errors.title = `At least ${TITLE_MIN} characters.`;
  if (changed('description') && draft.description.trim() === '') errors.description = 'Say what should exist when it is done.';
  const edits: Edits = {
    ...(changed('title') ? { title: draft.title.trim() } : {}),
    ...(changed('description') ? { description: draft.description.trim() } : {}),
    ...(changed('constraints') ? { constraints: lines(draft.constraints) } : {}),
    ...(changed('scope') ? { scope: lines(draft.scope) } : {}),
    ...(changed('intent') ? { intent: draft.intent } : {}),
    ...(changed('ceiling') ? { spendCeilingUsd: ceiling(draft.ceiling, errors) } : {}),
    ...(changed('attempts', 'tokens', 'toolCalls', 'minutes') ? { budget: budget(draft, errors) } : {}),
  };
  if (Object.keys(errors).length > 0) return { errors };
  return { edits: Object.keys(edits).length > 0 ? edits : undefined };
}

function ceiling(typedAmount: string, errors: DraftErrors): number {
  const amount = parseDollars(typedAmount, { max: CEILING_MAX_USD, zero: false });
  if ('usd' in amount) return amount.usd;
  errors.ceiling = amount.error;
  return 0;
}

function budget(draft: DecisionDraft, errors: DraftErrors): NonNullable<Edits['budget']> {
  const whole = (field: 'attempts' | 'tokens' | 'toolCalls') => {
    const n = Number(draft[field].replaceAll(',', ''));
    if (!Number.isInteger(n) || n < 1) errors[field] = 'A whole number, at least 1.';
    return n;
  };
  const minutes = Number(draft.minutes);
  if (!(minutes > 0)) errors.minutes = 'A number of minutes, more than 0.';
  return { attempts: whole('attempts'), tokens: whole('tokens'), toolCalls: whole('toolCalls'), wallClockMs: Math.round(minutes * MINUTE) };
}

/** The same draft over a newer version: what the person typed stays, and the rest is the newer version's. */
export function rebased(draft: DecisionDraft, read: Proposal, latest: Proposal): DecisionDraft {
  const proposed = draftOf(read);
  const next = { ...draftOf(latest) };
  for (const field of Object.keys(next) as (keyof DecisionDraft)[]) {
    if (draft[field] !== proposed[field]) Object.assign(next, { [field]: draft[field] });
  }
  return next;
}

export interface Change {
  part: string;
  was: string;
  now: string;
}

/** Every part of a proposal that reads differently in `latest`. */
export function whatChanged(read: Proposal, latest: Proposal): Change[] {
  const now = partsOf(latest);
  return Object.entries(partsOf(read)).flatMap(([part, was]) => (was === now[part] ? [] : [{ part, was, now: now[part]! }]));
}

function partsOf(proposal: Proposal): Record<string, string> {
  return {
    'Why it is proposed': proposal.rationale,
    'Why it has not started': proposal.heldBecause ?? '',
    ...commissionParts(proposal),
    'Evidence quoted': quotedEvidence(proposal) ?? '',
    'What prompted it': proposal.evidence.join('\n'),
  };
}

/** What a proposal would run, part by part; a part with nothing in it is blank. */
export function commissionParts(proposal: Proposal): Record<string, string> {
  const { title, description, constraints, scope, intent, ceiling: most, attempts, tokens, toolCalls, minutes } = draftOf(proposal);
  return {
    Title: title,
    'What should exist when it is done': description,
    Constraints: constraints,
    Scope: scope,
    Intent: isRefresh(proposal) ? '' : intent,
    'Most it may spend': most === '' ? '' : dollars(Number(most)),
    'Limits for each goal in it': `${count(Number(attempts))} attempts, ${count(Number(tokens))} tokens, ${count(Number(toolCalls))} tool calls, ${minutes} minutes`,
  };
}

/** Words from outside the factory that the job will be given, if any. */
export function quotedEvidence({ commission }: Proposal): string | null {
  const quoted = commission.spec['evidence'];
  if (quoted === undefined || quoted === null) return null;
  return typeof quoted === 'string' ? quoted : JSON.stringify(quoted, null, 2);
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);
const isIntent = (value: unknown): value is Intent => value === 'production' || value === 'spike' || value === 'characterization';
