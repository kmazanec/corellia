/**
 * What one job produced, whether it has finished or not. Everything here comes
 * from the job's events through the control plane; the repo and the worker's
 * disk are never asked.
 */

import { Link } from '@tanstack/react-router';

import { hasEnded, useArtifacts, useJob } from '../api/artifacts';
import { Crumbs } from '../components/Crumbs';
import { Figures } from '../components/Frame';
import { StateMark } from '../components/StateMark';
import type { JobArtifacts } from '../factory';
import { count } from '../lib/format';
import { Acceptance } from './artifacts/Acceptance';
import { ChangesPanel } from './artifacts/Changes';
import { DeliveryPanel } from './artifacts/Delivery';
import { EmissionsPanel } from './artifacts/Emissions';
import { KnowledgePanel } from './artifacts/Knowledge';
import { LookupsPanel } from './artifacts/Lookups';

export function ArtifactsView({ jobId }: { jobId: string }) {
  const { data: job, error: jobError } = useJob(jobId);
  const { data: artifacts, error } = useArtifacts(jobId, job?.lastSeq);
  const problem = jobError ?? error;
  const ended = job !== undefined && hasEnded(job);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Crumbs
          above={[
            <Link to="/">Jobs</Link>,
            <Link to="/jobs/$jobId" params={{ jobId }}>
              {jobId}
            </Link>,
          ]}
          here="Artifacts"
        />
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-4">
          <h1 className="goal-title min-w-0 text-[clamp(20px,2.4vw,28px)] text-paper [overflow-wrap:anywhere]">{job?.title ?? jobId}</h1>
          <Link to="/jobs/$jobId" params={{ jobId }} className="btn">
            Goal tree
          </Link>
        </div>
      </div>
      {problem ? <p className="font-mono text-[12px] text-oxblood-bright">{problem.message}</p> : null}
      {job && artifacts ? (
        <>
          <Figures items={[{ label: 'State', value: <StateMark state={job.status} /> }, ...tally(artifacts)]} />
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
            <div className="flex min-w-0 flex-col gap-6">
              <Acceptance acceptance={artifacts.acceptance} ended={ended} />
              <ChangesPanel jobId={jobId} changes={artifacts.changes} version={job.lastSeq} ended={ended} />
              <EmissionsPanel jobId={jobId} emissions={artifacts.emissions} ended={ended} />
            </div>
            <div className="flex min-w-0 flex-col gap-6">
              <DeliveryPanel branches={artifacts.branches} ended={ended} />
              <LookupsPanel lookups={artifacts.lookups} />
              <KnowledgePanel knowledge={artifacts.knowledge} />
            </div>
          </div>
        </>
      ) : problem ? null : (
        <p className="font-prose italic text-paper-2">Reading the log…</p>
      )}
    </div>
  );
}

function tally({ acceptance, changes, branches, lookups }: JobArtifacts) {
  const rounds = acceptance.items.flatMap((sheet) => sheet.round ?? []);
  const sum = (of: 'passing' | 'total') => rounds.reduce((n, round) => n + round[of], 0);
  return [
    { label: 'Checks passed', value: rounds.length > 0 ? `${count(sum('passing'))} of ${count(sum('total'))}` : '—' },
    { label: 'Files changed', value: changes ? count(changes.files.total) : '—' },
    { label: 'Pull requests', value: count(branches.items.reduce((n, branch) => n + branch.pullRequests.length, 0)) },
    { label: 'Lookups', value: count(lookups.facts.total + lookups.rechecked.total + lookups.downloads.total) },
  ];
}
