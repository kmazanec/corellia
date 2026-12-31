/** What the job promised, and whether the latest round found it true. */

import { Plate } from '../../components/Frame';
import type { JobArtifacts } from '../../factory';

type Sheet = JobArtifacts['acceptance']['items'][number];
type Criterion = Sheet['criteria']['items'][number];

const RESULT = {
  met: { glyph: '✓', label: 'met', className: 'text-moss' },
  unmet: { glyph: '✗', label: 'not met', className: 'text-oxblood' },
  overruled: { glyph: '—', label: 'overruled by a reviewer', className: 'text-ink-soft' },
  'not-run': { glyph: '◇', label: 'not checked yet', className: 'text-ink-soft' },
} as const;

export function Acceptance({ acceptance, ended }: { acceptance: JobArtifacts['acceptance']; ended: boolean }) {
  if (acceptance.items.length === 0) {
    return (
      <Plate title="Acceptance">
        <p className="py-4 text-center font-prose text-[15px] italic text-ink-soft">{ended ? 'This job ran without acceptance criteria.' : 'No acceptance criteria yet.'}</p>
      </Plate>
    );
  }
  return acceptance.items.map((sheet) => <SheetPlate key={sheet.goalId} sheet={sheet} titled={acceptance.items.length > 1} />);
}

function SheetPlate({ sheet, titled }: { sheet: Sheet; titled: boolean }) {
  const { round, criteria } = sheet;
  return (
    <Plate title="Acceptance" {...(round ? { number: `Round ${round.number}` } : {})} caption={round ? standing(round) : 'The checks are written. No round has been assessed yet.'}>
      {titled ? <p className="goal-title mb-2 text-[15px] text-ink">{sheet.title}</p> : null}
      <ul className="flex flex-col divide-y divide-line-soft/60">
        {criteria.items.map((criterion) => (
          <CriterionRow key={criterion.id} criterion={criterion} />
        ))}
      </ul>
      {criteria.total > criteria.items.length ? <p className="mt-2 font-mono text-[10.5px] text-ink-soft">{criteria.total - criteria.items.length} more not shown</p> : null}
      {round && round.passingUnlisted > 0 ? (
        <p className="mt-3 font-prose text-[13.5px] italic text-ink-soft">
          {round.passingUnlisted === 1 ? 'One more check' : `${round.passingUnlisted} more checks`}, required by the commission, passed.
        </p>
      ) : null}
      {round && round.judge.findings.length > 0 ? (
        <div className="mt-3 border-t border-line-soft pt-3">
          <p className="field-label">What the reviewer found</p>
          <ul className="flex flex-col gap-1 font-prose text-[14px] text-ink">
            {round.judge.findings.map((finding, i) => (
              <li key={i} className="border-l-2 border-oxblood/50 pl-2.5 [overflow-wrap:anywhere]">
                {finding}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Plate>
  );
}

function CriterionRow({ criterion }: { criterion: Criterion }) {
  const { glyph, label, className } = RESULT[criterion.result];
  return (
    <li className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-2 py-2.5">
      <span aria-hidden className={`font-mono text-[14px] leading-6 ${className}`}>
        {glyph}
      </span>
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-prose text-[15px] leading-snug text-ink">
          {criterion.claim || criterion.id} <span className={`ml-1 whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.1em] ${className}`}>{label}</span>
        </p>
        <p className="mt-0.5 font-mono text-[11px] text-ink-soft">{criterion.check ?? criterion.id}</p>
        {criterion.amended ? (
          <p className="mt-0.5 font-prose text-[13px] italic text-ink-soft">
            Looked for “{criterion.amended.from}” until the code settled on “{criterion.amended.to}”: {criterion.amended.evidence}.
          </p>
        ) : null}
      </div>
    </li>
  );
}

const OUTCOME: Record<string, string> = {
  done: 'The job is finished.',
  continue: 'The job goes on to another round.',
  'halt-no-progress': 'The job stopped: a round brought it no closer.',
  'halt-max-rounds': 'The job stopped: it used all its rounds.',
  'halt-ceiling': 'The job stopped at its spend ceiling.',
  'halt-deadline': 'The job stopped at its time limit.',
};

function standing(round: NonNullable<Sheet['round']>): string {
  const checks = round.total === 0 ? 'No check to run' : `${round.passing} of ${round.total} checks passed`;
  const judge = round.judge.pass ? 'the reviewer accepted the work' : 'the reviewer did not accept the work';
  return `${checks}; ${judge}. ${OUTCOME[round.outcome] ?? ''}`.trim();
}
