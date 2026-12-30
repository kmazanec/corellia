/** The repos of an org that take jobs, and those that could. */

import { Link } from '@tanstack/react-router';
import { useState } from 'react';

import { useFleet } from '../../api/live';
import type { Org } from '../../api/orgs';
import { useAvailableRepos, useEnableRepo, type AvailableRepo } from '../../api/repos';
import { Answer, Nothing } from '../../components/Answer';
import { EnableRepo, WhatEnablingDoes } from '../../components/EnableRepo';
import { LineField } from '../../components/fields';
import { Panel } from '../../components/Frame';
import { Mark } from '../../components/Mark';
import { Sheet, SheetForm } from '../../components/Sheet';
import type { Fleet } from '../../factory';
import { count } from '../../lib/format';
import { dollars } from '../../lib/money';
import { REPO_STATUS } from '../../lib/repo-status';
import type { OrgStanding } from '../../lib/standing';

/** As many as can be looked through without searching. */
const SHOWN = 8;

type RepoRow = Fleet['repos'][number];
type Registered = RepoRow & Required<Pick<RepoRow, 'registration'>>;

export function OrgRepos({ org, standing }: { org: Org; standing: OrgStanding }) {
  const fleet = useFleet();
  const registered = fleet.data?.repos.filter((repo): repo is Registered => repo.registration?.orgId === org.id);
  return (
    <Panel title="Repos" className="min-w-0" aside={standing.factoryAdmin ? <EnableByName org={org} /> : null}>
      <Answer to={{ data: registered, error: fleet.error }}>
        {(repos) => (
          <div className="flex flex-col gap-5">
            {repos.length === 0 ? <Nothing>No repo of {org.login} that you can see takes jobs yet.</Nothing> : <RegisteredList repos={repos} />}
            <Available org={org} standing={standing} registered={new Set(repos.map((repo) => repo.repo))} />
          </div>
        )}
      </Answer>
    </Panel>
  );
}

function RegisteredList({ repos }: { repos: Registered[] }) {
  return (
    <ul className="flex flex-col">
      {repos.map(({ repo, registration: { status, defaultBranch, ceilingUsd } }) => {
        const [owner = '', name = ''] = repo.split('/');
        return (
          <li key={repo} className="border-b border-line/20 last:border-b-0">
            <Link to="/repos/$owner/$name" params={{ owner, name }} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-2.5 hover:bg-brass/5">
              <span className="min-w-0">
                <span className="block font-mono text-[13px] text-paper [overflow-wrap:anywhere]">{repo}</span>
                <span className="font-mono text-[10.5px] text-line-soft [overflow-wrap:anywhere]">
                  from {defaultBranch}
                  {ceilingUsd === null ? '' : ` · up to ${dollars(ceilingUsd)} a job`}
                </span>
              </span>
              <Mark tone={REPO_STATUS[status].tone}>{REPO_STATUS[status].label}</Mark>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Repos the App covers that nobody has enabled. One enabled before is in the list above, with its settings. */
function Available({ org, standing, registered }: { org: Org; standing: OrgStanding; registered: ReadonlySet<string> }) {
  const available = useAvailableRepos();
  const [search, setSearch] = useState('');
  return (
    <Answer to={available}>
      {(all) => {
        const repos = all.filter((one) => one.orgId === org.id && !registered.has(one.repo));
        if (repos.length === 0) return null;
        const found = repos.filter(({ repo }) => repo.toLowerCase().includes(search.trim().toLowerCase()));
        return (
          <div className="flex flex-col gap-2">
            <h4 className="annot">Not enabled</h4>
            {repos.length > SHOWN ? <LineField label={`Find one of ${count(repos.length)}`} value={search} onChange={setSearch} /> : null}
            <ul className="flex flex-col">
              {found.slice(0, SHOWN).map((one) => (
                <li key={one.repo} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line/20 py-2 last:border-b-0">
                  <span className="font-mono text-[13px] text-paper-2 [overflow-wrap:anywhere]">{one.repo}</span>
                  <MayEnable org={org} standing={standing} {...one} />
                </li>
              ))}
            </ul>
            {found.length > SHOWN ? <p className="annot">{count(found.length - SHOWN)} more: search by name</p> : null}
            {found.length === 0 ? <Nothing>None of them is called that.</Nothing> : null}
          </div>
        );
      }}
    </Answer>
  );
}

function MayEnable({ org, standing, repo, permission }: AvailableRepo & { org: Org; standing: OrgStanding }) {
  const runsRepo = permission === 'admin';
  if (runsRepo && standing.runsOrg) return <EnableRepo repo={repo} />;
  const whose = [...(runsRepo ? [] : ['the repo']), ...(standing.runsOrg ? [] : [org.login])].join(' and ');
  return <span className="font-prose text-[13px] italic text-line-soft">Needs an admin of {whose}</span>;
}

/** For a factory admin, whose own GitHub account may reach none of the org's repos. */
function EnableByName({ org }: { org: Org }) {
  return (
    <Sheet open="Enable by name" title={`Enable a repo of ${org.login}`}>
      {(close) => <EnableByNameForm org={org} close={close} />}
    </Sheet>
  );
}

function EnableByNameForm({ org, close }: { org: Org; close: () => void }) {
  const enable = useEnableRepo();
  const [repo, setRepo] = useState(`${org.login}/`);
  return (
    <SheetForm onSubmit={() => enable.mutate(repo.trim(), { onSuccess: close })} doing={enable} ready={/^[^/\s]+\/[^/\s]+$/.test(repo.trim())} act="Enable it" acting="Enabling…">
      <LineField label="Repo, as owner/name" value={repo} onChange={setRepo} autoFocus hint="One the App is installed on." />
      <div className="flex flex-col gap-2.5 font-prose text-[15px] leading-snug text-ink">
        <WhatEnablingDoes owner={org.login} />
      </div>
    </SheetForm>
  );
}
