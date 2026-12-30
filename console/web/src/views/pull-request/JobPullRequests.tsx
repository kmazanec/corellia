/** On a job's page: the pull request it opened and what became of it, or the round it is of another job's. */

import { Link } from '@tanstack/react-router';

import { useJobPullRequests, useReadAgainOn, type PullRequest } from '../../api/pull-requests';
import { Panel } from '../../components/Frame';
import { Mark } from '../../components/Mark';
import { StateMark } from '../../components/StateMark';
import type { WireEvent } from '../../factory';
import { usd, when } from '../../lib/format';
import { dollars } from '../../lib/money';
import { givenInShort, saidOf } from '../../lib/pull-request-words';
import { Directions } from './Directions';
import { OnGitHub } from './OnGitHub';
import { RoundPanel } from './RoundPanel';

/** `events` are the job's own as they arrive, or null until those there were are all in. */
export function JobPullRequests({ jobId, events }: { jobId: string; events: readonly WireEvent[] | null }) {
  const { data } = useJobPullRequests(jobId);
  useReadAgainOn(events === null ? null : String(events.filter(tellsOfOne).length));
  if (data === undefined) return null;
  return (
    <>
      {data.revision ? <RoundPanel jobId={jobId} revision={data.revision} /> : null}
      {data.opened.map((pullRequest) => (
        <Opened key={pullRequest.url} pullRequest={pullRequest} />
      ))}
    </>
  );
}

const tellsOfOne = ({ event: { type } }: WireEvent): boolean => type.startsWith('pr-') || type === 'review-item-answered';

export function Opened({ pullRequest }: { pullRequest: PullRequest }) {
  const { tone, label, sentence } = saidOf(pullRequest);
  const { directed, money } = pullRequest;
  return (
    <Panel title="Pull request" aside={<Mark tone={tone}>{label}</Mark>}>
      <div className="flex flex-col gap-3">
        <div>
          <p className="font-mono text-[12.5px]">
            <OnGitHub pullRequest={pullRequest} />
          </p>
          <p className="mt-1 font-prose text-[16px] text-paper [overflow-wrap:anywhere]">{sentence}</p>
          {label === 'Ready to merge' ? <p className="font-prose text-[14px] text-paper-2">Whether to merge it is for a person to decide, on GitHub.</p> : null}
        </div>
        <Rounds revisions={pullRequest.revisions} />
        <p className="font-prose text-[14px] text-paper-2 [overflow-wrap:anywhere]">
          {dollars(money.spentUsd)} spent on it so far, this job and its rounds together. {dollars(money.leftUsd)} is left of {dollars(money.allowedUsd)}.
          {directed ? ` ${directed.by} last told the factory to ${directed.action === 'stop' ? 'leave it alone' : 'go on'}, ${when(directed.at)}.` : null}
        </p>
        <Directions pullRequest={pullRequest} />
      </div>
    </Panel>
  );
}

function Rounds({ revisions }: Pick<PullRequest, 'revisions'>) {
  if (revisions.length === 0) return <p className="font-prose text-[14px] italic text-line-soft">It has not been revised.</p>;
  return (
    <ol aria-label="Rounds" className="flex flex-col border-y border-line/20">
      {revisions.map(({ jobId, round, status, costUsd, items }) => (
        <li key={jobId} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-line/20 px-1 py-2 last:border-b-0">
          <Link to="/jobs/$jobId" params={{ jobId }} className="font-mono text-[12px] text-brass-bright underline decoration-brass/50 underline-offset-2 hover:decoration-brass-bright">
            Round {round}
          </Link>
          {status === null ? null : <StateMark state={status} />}
          <span className="min-w-0 flex-1 basis-[220px] font-prose text-[14px] text-paper-2 [overflow-wrap:anywhere]">For {givenInShort(items)}</span>
          <span className="font-mono text-[11.5px] tabular-nums text-line-soft">{usd(costUsd)}</span>
        </li>
      ))}
    </ol>
  );
}
