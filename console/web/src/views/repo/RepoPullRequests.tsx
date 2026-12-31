import { Link } from '@tanstack/react-router';

import { usePullRequests } from '../../api/pull-requests';
import { Answer, Nothing } from '../../components/Answer';
import { Panel } from '../../components/Frame';
import { PullRequestList } from '../pull-request/PullRequestList';

/** The factory's pull requests on a repo that have not ended. */
export function RepoPullRequests({ slug }: { slug: string }) {
  const pullRequests = usePullRequests(slug);
  return (
    <Panel
      title="Open pull requests"
      aside={
        <Link to="/pull-requests" className="annot hover:text-brass-bright">
          All of them
        </Link>
      }
    >
      <Answer to={pullRequests}>
        {(all) => {
          const open = all.filter((p) => p.ended === null);
          return open.length === 0 ? <Nothing>The factory has none open here.</Nothing> : <PullRequestList pullRequests={open} />;
        }}
      </Answer>
    </Panel>
  );
}
