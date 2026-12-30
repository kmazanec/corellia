import { Link } from '@tanstack/react-router';

import type { PullRequest } from '../../api/pull-requests';
import { Mark } from '../../components/Mark';
import { ago } from '../../lib/format';
import { saidOf } from '../../lib/pull-request-words';
import { useNow } from '../../lib/use-now';
import { OnGitHub } from './OnGitHub';

/** Pull requests, each with where it stands and the way to the job that opened it. */
export function PullRequestList({ pullRequests }: { pullRequests: readonly PullRequest[] }) {
  const now = useNow(30_000);
  return (
    <ul className="flex flex-col">
      {pullRequests.map((pullRequest) => (
        <li key={pullRequest.url} className="flex flex-col gap-1 border-b border-line/20 px-1 py-3 last:border-b-0">
          <Line pullRequest={pullRequest} now={now} />
        </li>
      ))}
    </ul>
  );
}

function Line({ pullRequest, now }: { pullRequest: PullRequest; now: number }) {
  const { title, openedBy, openedAt, standing, ended, revisions } = pullRequest;
  const { tone, label, sentence } = saidOf(pullRequest);
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <Link to="/jobs/$jobId" params={{ jobId: openedBy }} className="goal-title min-w-0 text-[16px] text-paper [overflow-wrap:anywhere] hover:text-brass-bright">
          {title}
        </Link>
        <Mark tone={tone}>{label}</Mark>
      </div>
      <p className="font-prose text-[14px] text-paper-2 [overflow-wrap:anywhere]">{sentence}</p>
      <p className="font-mono text-[10.5px] text-line-soft [overflow-wrap:anywhere]">
        <OnGitHub pullRequest={pullRequest} /> · {roundsOf(revisions.length)} · {ago(ended?.at ?? standing?.since ?? openedAt, now)}
      </p>
    </>
  );
}

const roundsOf = (n: number): string => (n === 0 ? 'not revised' : n === 1 ? 'revised once' : `revised ${n} times`);
