/** The files a job changed, each opening to the lines that changed and the content a goal handed up for it. */

import { useState } from 'react';
import { ToggleButton } from 'react-aria-components';

import { Nothing } from '../../components/Answer';
import { Panel } from '../../components/Frame';
import { tabClass } from '../../components/LinkTabs';
import type { JobArtifacts } from '../../factory';
import { count } from '../../lib/format';
import { Body } from './Body';
import { Diff } from './Diff';
import { Fold, Remarks, Rest } from './parts';

type Changes = NonNullable<JobArtifacts['changes']>;
type ChangedFile = Changes['files']['items'][number];

const STATUS = {
  added: { mark: 'A', className: 'text-moss-pale' },
  modified: { mark: 'M', className: 'text-brass-bright' },
  deleted: { mark: 'D', className: 'text-oxblood-bright' },
  renamed: { mark: 'R', className: 'text-teal-bright' },
} as const;

/** Why a file's changed lines are not there to read. */
const NO_LINES = {
  binary: 'It is not text, so no lines are shown.',
  'credential-file': 'Its name says it may hold credentials, so its lines were not recorded.',
  'file-too-large': 'It is too large for its lines to be recorded.',
  'record-full': 'The job changed too much for the lines of every file to be recorded, and these were left out.',
  unreadable: 'Its lines could not be read when the job’s run ended.',
} as const;

export function ChangesPanel({ jobId, changes, version, ended }: { jobId: string; changes: Changes | null; version: number; ended: boolean }) {
  return (
    <Panel title="Files changed" aside={changes ? <span className="annot">{count(changes.files.total)}</span> : null}>
      {changes === null ? (
        <Nothing>{ended ? 'The job ended without recording which files it changed.' : 'Nothing yet. The list appears when the job’s run ends.'}</Nothing>
      ) : changes.files.items.length === 0 ? (
        <Nothing>The job changed no files.</Nothing>
      ) : (
        <ul className="flex flex-col divide-y divide-line/20">
          {changes.files.items.map((file) => (
            <li key={file.path}>
              {file.goalId === null && file.diff === null ? (
                <div className="py-1.5 pl-5">
                  <FileLine file={file} />
                </div>
              ) : (
                <Fold summary={<FileLine file={file} />}>
                  <FileView jobId={jobId} file={file} version={version} />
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

/** The lines that changed, or the whole file as it was handed up: whichever there is, and a choice when there are both. */
export function FileView({ jobId, file: { path, diff, goalId }, version }: { jobId: string; file: ChangedFile; version: number }) {
  const readable = diff === 'whole' || diff === 'cut';
  const [whole, setWhole] = useState(false);
  const body = goalId === null ? null : <Body jobId={jobId} goalId={goalId} path={path} version={version} />;
  if (!readable) {
    return (
      <>
        {diff ? <p className="mb-2 font-prose text-[13px] italic text-line-soft">{NO_LINES[diff]}</p> : null}
        {body}
      </>
    );
  }
  const lines = <Diff jobId={jobId} path={path} version={version} />;
  if (body === null) return lines;
  return (
    <>
      <div role="group" aria-label={`What to show of ${path}`} className="mb-2 inline-flex border border-line/50">
        <ToggleButton isSelected={!whole} onChange={() => setWhole(false)} className={`cursor-pointer ${tabClass(!whole)}`}>
          What changed
        </ToggleButton>
        <ToggleButton isSelected={whole} onChange={() => setWhole(true)} className={`cursor-pointer ${tabClass(whole)}`}>
          Whole file
        </ToggleButton>
      </div>
      {whole ? body : lines}
    </>
  );
}

function FileLine({ file: { path, from, change, inScope } }: { file: ChangedFile }) {
  const status = change ? STATUS[change.status] : null;
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 font-mono text-[12px]">
      <span className="min-w-0 flex-1 basis-[180px] text-paper [overflow-wrap:anywhere]">
        {status && change ? (
          <abbr title={change.status} className={`mr-2 no-underline ${status.className}`}>
            {status.mark}
          </abbr>
        ) : null}
        {from ? <span className="text-line-soft">{from} → </span> : null}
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
