/**
 * The acceptance criteria a job was held to, and how the latest round found
 * them (ADR-031, ADR-032). A job has one sheet for each goal that works in
 * rounds: the checklist one of its children wrote, read against the round's
 * record, which counts what passed and names what did not.
 */

import { parseAcceptanceCriteria, type FactoryEvent } from '../../factory.js';
import { capLine, capLines, capList, type CappedList } from './capped.js';
import { criteriaOf, reportOf, verdictOf, type CriterionPayload } from './payloads.js';

const MAX_CRITERIA = 200;
const MAX_SHEETS = 100;
const UNMET = 'unmet:';

export interface CriterionLine {
  id: string;
  claim: string;
  /** The check that decides it, in words. Null for one the commission declared, whose check is not in the log. */
  check: string | null;
  result: 'met' | 'unmet' | 'not-run';
  /** Set when the check's anchor was moved to the name the code uses (ADR-062). */
  amended: { from: string; to: string; evidence: string } | null;
}

export interface AcceptanceSheet {
  goalId: string;
  title: string;
  criteria: CappedList<CriterionLine>;
  /** Null until a round has been assessed. */
  round: {
    number: number;
    outcome: string;
    passing: number;
    total: number;
    /** Checks that passed and are not on the author's list: the commission declared them. */
    passingUnlisted: number;
    judge: { pass: boolean; findings: string[] };
  } | null;
}

type RoundAssessed = Extract<FactoryEvent, { type: 'round-assessed' }>;
type Amended = Extract<FactoryEvent, { type: 'criterion-amended' }>;

interface Gathered {
  title: string;
  authored: CriterionPayload[];
  round: RoundAssessed | null;
  amended: Map<string, Amended>;
}

export function acceptance(events: readonly FactoryEvent[]): CappedList<AcceptanceSheet> {
  return capList([...gather(events)], MAX_SHEETS, ([goalId, gathered]) => sheetOf(goalId, gathered));
}

function sheetOf(goalId: string, gathered: Gathered): AcceptanceSheet {
  const { title, authored, round } = gathered;
  const unmet = new Set(round?.diffDigest.filter((d) => d.startsWith(UNMET)).map((d) => d.slice(UNMET.length)));
  const listed = new Set(authored.map((c) => c.id));
  const unlisted = [...unmet].filter((id) => !listed.has(id));
  const lines = [...authored.map((c) => authoredLine(c, unmet, gathered)), ...unlisted.map(declaredLine)];
  return {
    goalId,
    title: capLine(title),
    criteria: capList(lines, MAX_CRITERIA, (line) => line),
    round: round && {
      number: round.round + 1,
      outcome: round.outcome,
      passing: round.passingCount,
      total: round.criteriaTotal,
      passingUnlisted: Math.max(0, round.criteriaTotal - lines.length),
      judge: withCappedFindings(verdictOf(round.judgeVerdict)),
    },
  };
}

/** Each goal that has a checklist or an assessed round, with the latest of both. */
function gather(events: readonly FactoryEvent[]): Map<string, Gathered> {
  const titles = new Map<string, string>();
  const parentOfAuthor = new Map<string, string>();
  const sheets = new Map<string, Gathered>();
  const sheet = (goalId: string): Gathered => {
    const found = sheets.get(goalId) ?? { title: titles.get(goalId) ?? goalId, authored: [], round: null, amended: new Map() };
    sheets.set(goalId, found);
    return found;
  };
  for (const e of events) {
    if (e.type === 'goal-received') {
      titles.set(e.goalId, e.goal.title);
      if (e.goal.type === 'author-acceptance-criteria' && e.goal.parentId !== null) parentOfAuthor.set(e.goalId, e.goal.parentId);
    } else if (e.type === 'emitted') {
      const parent = parentOfAuthor.get(e.goalId);
      const authored = parent === undefined ? [] : checklist(e);
      if (parent !== undefined && authored.length > 0) sheet(parent).authored = authored;
    } else if (e.type === 'round-assessed') {
      sheet(e.goalId).round = e;
    } else if (e.type === 'criterion-amended') {
      sheet(e.goalId).amended.set(e.criterionId, e);
    }
  }
  return sheets;
}

function checklist(e: Extract<FactoryEvent, { type: 'emitted' }>): CriterionPayload[] {
  const { artifact } = reportOf(e);
  if (artifact === null) return [];
  const parsed = parseAcceptanceCriteria({ kind: artifact.kind, files: artifact.files, text: artifact.text });
  return parsed.ok ? criteriaOf(parsed.criteria) : [];
}

function authoredLine(criterion: CriterionPayload, unmet: ReadonlySet<string>, { round, amended }: Gathered): CriterionLine {
  const { id, claim, check } = criterion;
  const change = amended.get(id);
  return {
    id: capLine(id),
    claim: capLine(claim),
    check: capLine(describe(check, change?.to)),
    result: round === null ? 'not-run' : unmet.has(id) ? 'unmet' : 'met',
    amended: change ? { from: capLine(change.from), to: capLine(change.to), evidence: capLine(change.evidence) } : null,
  };
}

function declaredLine(id: string): CriterionLine {
  return { id: capLine(id), claim: 'Declared by the commission.', check: null, result: 'unmet', amended: null };
}

function describe(check: CriterionPayload['check'], anchorNow: string | undefined): string {
  if ('script' in check) return `the “${check.script}” script passes`;
  if ('capture' in check) return `the “${check.capture}” capture runs`;
  const anchor = anchorNow ?? check.anchor;
  return anchor === undefined ? `${check.file} exists` : `${check.file} contains “${anchor}”`;
}

function withCappedFindings(verdict: { pass: boolean; findings: string[] }): { pass: boolean; findings: string[] } {
  return { pass: verdict.pass, findings: capLines(verdict.findings) };
}
