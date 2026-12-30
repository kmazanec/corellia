/**
 * The text of an iteration record: what was delivered, from which issue, and
 * the run's evidence. Every line is rendered from the goal, the report, and the
 * event log; no model writes any of it.
 */

import type { BlockedModule } from '../contract/report.js';
import type { RunEvidence, Tally } from '../eventlog/run-evidence.js';

/** Everything a delivery's documents say about it. */
export interface DeliveryRecord {
  title: string;
  /** The root goal's id, which is the commission's id and names the run in the event log. */
  intentId: string;
  /** Wall-clock ms the delivery finished. */
  at: number;
  /** Slug of the issue the commission came from. */
  sourceIssue: string | null;
  evidence: RunEvidence;
  /** Files under docs/adrs/ the work added or changed. */
  adrs: AdrRef[];
  /** Modules that blocked; empty when all of the work was delivered. */
  undelivered: readonly BlockedModule[];
}

export interface AdrRef {
  /** `ADR-061` */
  id: string;
  /** `ADR-061-tiers-are-bands.md` */
  file: string;
}

export function deliveryStatus(record: DeliveryRecord): 'delivered' | 'partially delivered' {
  return record.undelivered.length === 0 ? 'delivered' : 'partially delivered';
}

export function renderIterationRecord(record: DeliveryRecord): string {
  const status = deliveryStatus(record);
  const title = oneLine(record.title);
  return [
    '---',
    'type: iteration',
    `title: ${JSON.stringify(title)}`,
    `description: ${JSON.stringify(`${capitalize(status)} by the factory: ${title}`)}`,
    'tags: [iteration, delivered]',
    `timestamp: ${new Date(record.at).toISOString()}`,
    `status: ${status}`,
    '---',
    '',
    `# ${title}`,
    '',
    '## Source',
    '',
    record.sourceIssue === null
      ? `Commissioned as \`${record.intentId}\`.`
      : `Commissioned as \`${record.intentId}\` from the issue \`${record.sourceIssue}\`.`,
    '',
    '## What landed',
    '',
    ...landedLines(record),
    '',
    '## Run evidence',
    '',
    ...evidenceLines(record.evidence),
    '',
    ...(record.undelivered.length === 0
      ? []
      : ['## Not delivered', '', ...record.undelivered.map((m) => `- **${oneLine(m.title)}**: ${brief(m.blocker)}`), '']),
  ].join('\n');
}

function landedLines(record: DeliveryRecord): string[] {
  const prs = record.evidence.pullRequests.map((url) => `- Pull request: <${url}>`);
  const adrs = record.adrs.map((adr) => `- [${adr.id}](../../adrs/${adr.file})`);
  const lines = [...prs, ...adrs];
  return lines.length > 0 ? lines : ['The commit that adds this record carries the work.'];
}

function evidenceLines(evidence: RunEvidence): string[] {
  const total = evidence.goals.reduce((sum, g) => sum + g.count, 0);
  const spend = evidence.spentUsd === null ? 'spend not reported' : `$${evidence.spentUsd.toFixed(2)}`;
  return [
    `- **Goals:** ${total} (${evidence.goals.map(goalCount).join(', ')})`,
    `- **Spend:** ${spend}, ${evidence.tokens} tokens, ${Math.round(evidence.elapsedMs / 60_000)} min`,
    ...evidence.rounds.map((r) => `- **Round ${r.round}:** ${r.passing}/${r.total} criteria passing, ${r.outcome}`),
    ...(evidence.verdicts.length > 0 ? [`- **Verdicts:** ${evidence.verdicts.map(verdictCount).join('; ')}`] : []),
    `- **Recovery:** ${evidence.repairs} repairs, ${evidence.escalations} tier escalations`,
    ...evidence.blockers.map((b) => `- **Blocked:** ${oneLine(b.title)} (\`${b.type}\`): ${brief(b.reason)}`),
  ];
}

function goalCount(row: RunEvidence['goals'][number]): string {
  return `${row.count} \`${row.type}\`${row.blocked > 0 ? `, ${row.blocked} blocked` : ''}`;
}

function verdictCount(tally: Tally): string {
  return `${tally.name} ${tally.passed} passed, ${tally.failed} failed`;
}

const REASON_CAP = 240;

/**
 * A blocker's first line, cut to length and stripped of absolute paths: the
 * record is committed to the repo, and where the run's worktree sat is not
 * something a reader of that repo should see.
 */
function brief(reason: string): string {
  const line = oneLine(reason).replace(/(^|[\s("'`])\/[^\s"'`)]*\//g, '$1');
  return line.length <= REASON_CAP ? line : `${line.slice(0, REASON_CAP - 1).trimEnd()}…`;
}

export function oneLine(text: string): string {
  return text.split('\n')[0]!.trim();
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
