/** Where the work went: branches, commits, and pull requests. */

import { Nothing } from '../../components/Answer';
import { LoggedUrl } from '../../components/LoggedUrl';
import { Panel } from '../../components/Frame';
import type { JobArtifacts } from '../../factory';
import { Fold, Mono, Rest } from './parts';

type Branch = JobArtifacts['branches']['items'][number];

export function DeliveryPanel({ branches, ended }: { branches: JobArtifacts['branches']; ended: boolean }) {
  return (
    <Panel title="Where it went">
      {branches.items.length === 0 ? <Nothing>{ended ? 'No branch: this job did not work in a repo.' : 'No branch yet.'}</Nothing> : null}
      <ul className="flex flex-col gap-4">
        {branches.items.map((branch) => (
          <li key={branch.name}>
            <BranchEntry branch={branch} ended={ended} />
          </li>
        ))}
      </ul>
      <Rest list={branches} />
    </Panel>
  );
}

function BranchEntry({ branch, ended }: { branch: Branch; ended: boolean }) {
  const { name, commits, pullRequests } = branch;
  return (
    <>
      {pullRequests.map((url) => (
        <div key={url} className="mb-2 font-mono text-[12px]">
          <p className="annot">Pull request</p>
          <LoggedUrl url={url} />
        </div>
      ))}
      <p className="annot">Branch</p>
      <Mono className="text-paper">{name}</Mono>
      <p className="mt-1 font-prose text-[14px] text-paper-2">{standing(branch, ended)}</p>
      {commits.items.length > 0 ? (
        <Fold summary={<span className="annot">{commits.total === 1 ? '1 commit' : `${commits.total} commits`}</span>}>
          <ul className="flex flex-col gap-0.5">
            {commits.items.map((sha) => (
              <li key={sha}>
                <Mono>{sha}</Mono>
              </li>
            ))}
          </ul>
          <Rest list={commits} />
        </Fold>
      ) : null}
    </>
  );
}

function standing({ state, pushed, reason }: Branch, ended: boolean): string {
  if (state === 'open') return ended ? 'Never collected: the job ended first.' : 'Being worked on.';
  if (state === 'kept') return `Stopped before it was collected${reason ? ` (${reason})` : ''}. The files are still on the worker.`;
  return pushed ? 'Committed and pushed.' : 'Committed on the worker, and not pushed.';
}
