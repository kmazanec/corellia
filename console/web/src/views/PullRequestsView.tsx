/** The pull requests the factory opened, those that need a person first (ADR-066). */

import { useFloor } from '../api/live';
import { usePullRequests, type PullRequest } from '../api/pull-requests';
import { Answer, Nothing } from '../components/Answer';
import { PageHead, Panel } from '../components/Frame';
import { LinkMark } from '../components/LinkMark';
import { saidOf, type Turn } from '../lib/pull-request-words';
import { useNow } from '../lib/use-now';
import { PullRequestList } from './pull-request/PullRequestList';

/** How long one that has ended stays on the page. */
const LATELY_MS = 14 * 24 * 60 * 60_000;

const GROUPS: { turn: Turn; title: string; none: string | null }[] = [
  { turn: 'person', title: 'Needs a person', none: 'None is ready to merge, and none is stuck.' },
  { turn: 'factory', title: 'The factory is on it', none: 'The factory is working on none.' },
  { turn: 'nobody', title: 'Left alone', none: null },
  { turn: 'over', title: 'Ended in the last two weeks', none: 'None has ended lately.' },
];

export function PullRequestsView() {
  // The jobs' stream is what tells of a change while the page is open.
  const { link } = useFloor();
  const pullRequests = usePullRequests();
  return (
    <div className="flex flex-col gap-6">
      <PageHead title="Pull requests" aside={<LinkMark state={link} />}>
        What the factory opened on GitHub. It answers reviews and fixes failing checks until one is ready. Whether to merge it is for a person to decide.
      </PageHead>
      <Answer to={pullRequests}>{(all) => <Groups pullRequests={all} />}</Answer>
    </div>
  );
}

function Groups({ pullRequests }: { pullRequests: PullRequest[] }) {
  const now = useNow(60_000);
  const shown = pullRequests.filter(({ ended }) => ended === null || now - ended.at < LATELY_MS);
  return GROUPS.map(({ turn, title, none }) => {
    const group = shown.filter((p) => saidOf(p).turn === turn);
    if (group.length === 0 && none === null) return null;
    return (
      <Panel key={turn} title={title} aside={<span className="annot">{group.length}</span>}>
        {group.length === 0 ? <Nothing>{none}</Nothing> : <PullRequestList pullRequests={group} />}
      </Panel>
    );
  });
}
