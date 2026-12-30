/** On a revision's page: which pull request it revises, and everything it was given with the answer to each. */

import { Link } from '@tanstack/react-router';

import type { ReviewItem, Revision } from '../../api/pull-requests';
import { Panel } from '../../components/Frame';
import { Mark } from '../../components/Mark';
import type { JobStatus } from '../../factory';
import { headingOf, outcomeOf } from '../../lib/pull-request-words';
import { OnGitHub } from './OnGitHub';

const UNDER_WAY: readonly (JobStatus | null)[] = ['queued', 'running', 'parked', null];

export function RevisionPanel({ jobId, revision: { pullRequest, round, items } }: { jobId: string; revision: Revision }) {
  const status = pullRequest.revisions.find((r) => r.jobId === jobId)?.status ?? null;
  const over = !UNDER_WAY.includes(status);
  return (
    <Panel title={`Revision ${round} of a pull request`} aside={<span className="annot">{items.length === 1 ? '1 thing to deal with' : `${items.length} things to deal with`}</span>}>
      <p className="mb-3 font-prose text-[15px] text-paper-2 [overflow-wrap:anywhere]">
        This job revises <OnGitHub pullRequest={pullRequest} />, which was opened by the job{' '}
        <Link to="/jobs/$jobId" params={{ jobId: pullRequest.openedBy }} className="text-brass-bright underline decoration-brass/50 underline-offset-2 hover:decoration-brass-bright">
          {pullRequest.title}
        </Link>
        .
      </p>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li key={item.id} className="flex flex-col gap-2 border-t border-line/20 px-1 py-3">
            <Given item={item} over={over} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** One thing it was given. What it says was written outside the factory, so it is shown as text and nothing in it is a link. */
function Given({ item, over }: { item: ReviewItem; over: boolean }) {
  const heading = headingOf(item);
  const { tone, label } = outcomeOf(item, over);
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h4 className="min-w-0 font-mono text-[12px] text-paper [overflow-wrap:anywhere]">{heading}</h4>
        <Mark tone={tone}>{label}</Mark>
      </div>
      {item.text === null ? null : (
        <pre
          tabIndex={0}
          role="region"
          aria-label={heading}
          className="max-h-[220px] overflow-auto whitespace-pre-wrap border border-line/30 bg-ground px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-paper-2 [overflow-wrap:anywhere] [unicode-bidi:plaintext]"
        >
          {item.text}
        </pre>
      )}
      {item.answer === null ? null : (
        <p className="whitespace-pre-line border-l-2 border-brass/60 pl-3 font-prose text-[15px] text-paper [overflow-wrap:anywhere]">
          {item.answer.text}
          {item.answer.sha === null ? null : <span className="font-mono text-[11px] text-line-soft"> in {item.answer.sha.slice(0, 8)}</span>}
        </p>
      )}
    </>
  );
}
