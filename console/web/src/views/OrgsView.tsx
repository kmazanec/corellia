/** The orgs the reader can see, each leading to its own page. */

import { Link } from '@tanstack/react-router';

import { useMe, useViewer } from '../api/me';
import { useOrgs, type Org } from '../api/orgs';
import { Answer, Nothing } from '../components/Answer';
import { PageHead, Panel } from '../components/Frame';
import { Mark } from '../components/Mark';
import { ORG_STATUS } from '../lib/org-status';
import { orgStanding } from '../lib/standing';

export function OrgsView() {
  const orgs = useOrgs();
  return (
    <div className="flex flex-col gap-6">
      <PageHead title="Orgs">The GitHub accounts that installed the App. Each has its own model keys, repos, and spend caps.</PageHead>
      <Panel title="Installed on" aside={<span className="annot">{orgs.data ? `${orgs.data.length} ${orgs.data.length === 1 ? 'org' : 'orgs'}` : '…'}</span>}>
        <Answer to={orgs}>{(all) => (all.length === 0 ? <NoOrgs /> : <OrgList orgs={all} />)}</Answer>
      </Panel>
    </div>
  );
}

function OrgList({ orgs }: { orgs: Org[] }) {
  const viewer = useViewer();
  return (
    <ul className="flex flex-col">
      {orgs.map((org) => (
        <li key={org.id} className="border-b border-line/20 last:border-b-0">
          <Link to="/orgs/$orgId" params={{ orgId: org.id }} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-2 py-3 hover:bg-brass/5">
            <span className="font-mono text-[14px] text-paper [overflow-wrap:anywhere]">{org.login}</span>
            <span className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
              {org.houseKeyAllowed ? <span className="annot">Uses the factory&rsquo;s key free</span> : null}
              <span className="annot">{orgStanding(viewer, org.id).place}</span>
              <Mark tone={ORG_STATUS[org.status].tone}>{ORG_STATUS[org.status].label}</Mark>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function NoOrgs() {
  const { factoryAdmin } = useViewer();
  const installUrl = useMe().data?.installUrl;
  return (
    <Nothing>
      {factoryAdmin ? 'No GitHub account has installed the App. ' : 'No org you can reach has installed the App. An owner of the org on GitHub can install it. '}
      {installUrl ? (
        <a href={installUrl} className="not-italic text-brass-bright underline underline-offset-2">
          Install it on GitHub
        </a>
      ) : null}
    </Nothing>
  );
}
