/** The files a job changed, each opening to the content a goal handed up for it. */

import { Nothing } from '../../components/Answer';
import { Panel } from '../../components/Frame';
import type { JobArtifacts } from '../../factory';
import { count } from '../../lib/format';
import { Body } from './Body';
import { Fold, Remarks, Rest } from './parts';

type Changes = NonNullable<JobArtifacts['changes']>;
type ChangedFile = Changes['files']['items'][number];

const STATUS = {
  added: { mark: 'A', className: 'text-moss-pale' },
  modified: { mark: 'M', className: 'text-brass-bright' },
  deleted: { mark: 'D', className: 'text-oxblood-bright' },
  renamed: { mark: 'R', className: 'text-teal-bright' },
} as const;

export function ChangesPanel({ jobId, changes, version, ended }: { jobId: string; changes: Changes | null; version: number; ended: boolean }) {
  return (
    <Panel title="Files changed" aside={changes ? <span className="annot">{count(changes.files.total)}</span> : null}>
      {changes === null ? (
        <Nothing>{ended ? 'The job ended before its work was gathered onto a branch.' : 'Nothing yet. The list appears when the job’s work is gathered onto its branch.'}</Nothing>
      ) : changes.files.items.length === 0 ? (
        <Nothing>The job changed no files.</Nothing>
      ) : (
        <ul className="flex flex-col divide-y divide-line/20">
          {changes.files.items.map((file) => (
            <li key={file.path}>
              {file.goalId === null ? (
                <div className="py-1.5 pl-5">
                  <FileLine file={file} />
                </div>
              ) : (
                <Fold summary={<FileLine file={file} />}>
                  <Body jobId={jobId} goalId={file.goalId} path={file.path} version={version} />
                </Fold>
              )}
            </li>
          ))}
        </ul>
      )}
      {changes ? (
        <>
          <Rest list={changes.files} />
          {changes.tests ? <Tests tests={changes.tests} /> : null}
          <Remarks label="Contracts touched" lines={changes.contracts} />
        </>
      ) : null}
    </Panel>
  );
}

function FileLine({ file: { path, change, inScope } }: { file: ChangedFile }) {
  const status = change ? STATUS[change.status] : null;
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 font-mono text-[12px]">
      <span className="min-w-0 flex-1 basis-[180px] text-paper [overflow-wrap:anywhere]">
        {status && change ? (
          <abbr title={change.status} className={`mr-2 no-underline ${status.className}`}>
            {status.mark}
          </abbr>
        ) : null}
        {path}
      </span>
      {inScope ? null : <span className="text-[10px] uppercase tracking-[0.1em] text-oxblood-bright">outside its scope</span>}
      {change ? (
        <span className="tabular-nums">
          <span className="text-moss-pale">+{count(change.additions)}</span> <span className="text-oxblood-bright">−{count(change.deletions)}</span>
        </span>
      ) : null}
    </span>
  );
}

function Tests({ tests: { casesAdded, casesRemoved, removedCases } }: { tests: NonNullable<Changes['tests']> }) {
  return (
    <>
      <p className="mt-2 font-prose text-[14px] text-paper-2">
        Test cases: {count(casesAdded)} added, {count(casesRemoved)} removed.
      </p>
      <Remarks label="Tests removed" lines={removedCases} tone="text-oxblood-bright" />
    </>
  );
}
