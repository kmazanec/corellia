/** One org: what its jobs run on, which repos take jobs, and what it may spend. */

import { Link } from '@tanstack/react-router';

import { useViewer } from '../api/me';
import { useOrgs, type Org } from '../api/orgs';
import { Answer, Nothing } from '../components/Answer';
import { Crumbs } from '../components/Crumbs';
import { PageHead } from '../components/Frame';
import { Mark } from '../components/Mark';
import { ORG_STATUS } from '../lib/org-status';
import { orgStanding } from '../lib/standing';
import { BillingPanel } from './org/BillingPanel';
import { ModelKeysPanel } from './org/ModelKeysPanel';
import { OrgRepos } from './org/OrgRepos';
import { SpendPanel } from './org/SpendPanel';

export function OrgView({ orgId }: { orgId: string }) {
  const orgs = useOrgs();
  return (
    <Answer to={orgs}>
      {(all) => {
        const org = all.find((one) => one.id === orgId);
        return org ? <OrgPage org={org} /> : <Nothing>There is no org here that you can see.</Nothing>;
      }}
    </Answer>
  );
}

function OrgPage({ org }: { org: Org }) {
  const standing = orgStanding(useViewer(), org.id);
  const { tone, label, fix } = ORG_STATUS[org.status];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Crumbs above={[<Link to="/orgs">Orgs</Link>]} here={org.login} />
        <PageHead title={org.login} aside={<Mark tone={tone}>{label}</Mark>}>
          {org.accountType === 'User' ? 'A personal account.' : 'An organization.'} {standing.place}.
        </PageHead>
        {fix ? (
          <p role="alert" className="max-w-[70ch] border-l-2 border-oxblood pl-3 font-prose text-[15px] text-paper">
            {fix(org.login)}
          </p>
        ) : null}
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        {standing.belongs ? (
          <div className="flex min-w-0 flex-col gap-6">
            <ModelKeysPanel org={org} standing={standing} />
            <BillingPanel org={org} standing={standing} />
            <SpendPanel org={org} standing={standing} />
          </div>
        ) : null}
        <OrgRepos org={org} standing={standing} />
      </div>
    </div>
  );
}
