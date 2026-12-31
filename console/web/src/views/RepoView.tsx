/** One repo: whether it takes jobs, and what its admins settled for them (ADR-054). */

import { Link } from '@tanstack/react-router';
import { Button } from 'react-aria-components';

import { useFleet } from '../api/live';
import { useViewer } from '../api/me';
import { useDisableRepo, useRepo, useSyncRepo, type RegisteredRepo } from '../api/repos';
import { Answer, Fault } from '../components/Answer';
import { Crumbs } from '../components/Crumbs';
import { EnableRepo } from '../components/EnableRepo';
import { PageHead, Panel } from '../components/Frame';
import { Mark } from '../components/Mark';
import { Confirm } from '../components/Sheet';
import { when } from '../lib/format';
import { REPO_STATUS } from '../lib/repo-status';
import { orgStanding, repoStanding } from '../lib/standing';
import { RemoveRepo } from './repo/RemoveRepo';
import { RepoPullRequests } from './repo/RepoPullRequests';
import { SettingsForm } from './repo/SettingsForm';
import { SettingsList } from './repo/SettingsList';

export function RepoView({ slug }: { slug: string }) {
  const repo = useRepo(slug);
  return (
    <div className="flex flex-col gap-6">
      <Answer to={repo}>{(found) => <RepoPage key={found.slug} repo={found} />}</Answer>
    </div>
  );
}

function RepoPage({ repo }: { repo: RegisteredRepo }) {
  const viewer = useViewer();
  const { runsRepo } = repoStanding(viewer, useFleet().data?.repos.find((row) => row.repo === repo.slug)?.permission);
  const { runsOrg } = orgStanding(viewer, repo.orgId);
  const { tone, label, meaning } = REPO_STATUS[repo.status];
  const off = repo.status !== 'ready' && repo.status !== 'pending';
  return (
    <>
      <div className="flex flex-col gap-2">
        <Crumbs
          above={[
            <Link to="/orgs">Orgs</Link>,
            <Link to="/orgs/$orgId" params={{ orgId: repo.orgId }}>
              {repo.slug.split('/')[0]}
            </Link>,
          ]}
          here={repo.slug}
        />
        <PageHead title={repo.slug} aside={<Mark tone={tone}>{label}</Mark>}>
          {meaning}
        </PageHead>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {off && runsRepo && runsOrg ? <EnableRepo repo={repo.slug} openClass="btn primary" /> : null}
          {runsRepo ? <SyncButton slug={repo.slug} /> : null}
          {!off && runsRepo ? <DisableRepo slug={repo.slug} /> : null}
          {runsRepo ? <RemoveRepo slug={repo.slug} orgId={repo.orgId} /> : null}
        </div>
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          <RepoPullRequests slug={repo.slug} />
          {runsRepo ? <SettingsForm repo={repo} /> : <SettingsList repo={repo} />}
        </div>
        <Record repo={repo} />
      </div>
    </>
  );
}

function SyncButton({ slug }: { slug: string }) {
  const sync = useSyncRepo(slug);
  return (
    <>
      <Button className="btn" onPress={() => sync.mutate()} isPending={sync.isPending}>
        {sync.isPending ? 'Asking GitHub…' : 'Read again from GitHub'}
      </Button>
      {sync.error ? <Fault error={sync.error} /> : null}
    </>
  );
}

function DisableRepo({ slug }: { slug: string }) {
  return (
    <Confirm open="Disable" openClass="btn" title={`Disable ${slug}`} use={() => useDisableRepo(slug)} vars={undefined} act="Disable it" acting="Disabling…" dangerous>
      <p>No new job starts on {slug}. Jobs that are running finish. Queued ones wait until it is enabled again.</p>
      <p>Its settings are kept. Enabling it again takes an admin of the repo and of its org.</p>
    </Confirm>
  );
}

/** What the factory has noted about the repo. */
function Record({ repo }: { repo: RegisteredRepo }) {
  const { enabledBy, createdAt, configuredBy, configuredAt, lastSyncedAt, lastError, stack, stackWarning } = repo;
  return (
    <Panel title="On record">
      {lastError ? (
        <p role="alert" className="mb-3 border-l-2 border-oxblood pl-3 font-prose text-[14px] text-paper">
          Last problem: {lastError}
        </p>
      ) : null}
      {stackWarning ? <p className="mb-3 border-l-2 border-brass pl-3 font-prose text-[14px] text-paper">{stackWarning}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 font-mono text-[11.5px] text-line-soft [&_dd]:text-paper-2 [&_dd]:[overflow-wrap:anywhere]">
        <dt>Language</dt>
        <dd>{stack === null ? 'not known' : (stack.language ?? 'none GitHub names')}</dd>
        <dt>Enabled</dt>
        <dd>
          {when(createdAt)}, by {enabledBy}
        </dd>
        <dt>Settings</dt>
        <dd>{configuredAt === null ? 'never changed' : `${when(configuredAt)}, by ${configuredBy ?? 'nobody named'}`}</dd>
        <dt>GitHub read</dt>
        <dd>{lastSyncedAt === null ? 'not yet' : when(lastSyncedAt)}</dd>
      </dl>
    </Panel>
  );
}
