/** What each goal handed up to its parent, in the order of the tree. */

import { Link } from '@tanstack/react-router';

import { Nothing } from '../../components/Answer';
import { Panel } from '../../components/Frame';
import { StateMark } from '../../components/StateMark';
import type { JobArtifacts } from '../../factory';
import { bytes, count } from '../../lib/format';
import { Body } from './Body';
import { Fold, Mono, Remarks, Rest } from './parts';

type Emission = JobArtifacts['emissions']['items'][number];

export function EmissionsPanel({ jobId, emissions, ended }: { jobId: string; emissions: JobArtifacts['emissions']; ended: boolean }) {
  return (
    <Panel title="What each goal emitted" aside={<span className="annot">{count(emissions.total)}</span>}>
      {emissions.items.length === 0 ? <Nothing>{ended ? 'No goal finished.' : 'No goal has finished yet.'}</Nothing> : null}
      <ul className="flex flex-col divide-y divide-line/20">
        {emissions.items.map((emission) => (
          <li key={emission.goalId}>
            <Fold summary={<Heading emission={emission} />}>
              <EmissionDetail jobId={jobId} emission={emission} />
            </Fold>
          </li>
        ))}
      </ul>
      <Rest list={emissions} />
    </Panel>
  );
}

function Heading({ emission }: { emission: Emission }) {
  return (
    <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
      <span className="line-clamp-3 min-w-0 [overflow-wrap:anywhere]">
        <Mono className="mr-2 text-line-soft">{emission.goalType}</Mono>
        <span className="goal-title text-[14.5px] text-paper">{emission.title}</span>
      </span>
      <span className="flex items-baseline gap-4">
        <Mono className="text-line-soft">{outline(emission.artifact)}</Mono>
        <StateMark state={emission.state} />
      </span>
    </span>
  );
}

function EmissionDetail({ jobId, emission }: { jobId: string; emission: Emission }) {
  const { artifact, goalId, emittedAt } = emission;
  return (
    <div className="min-w-0">
      {emission.learned ? <p className="font-prose text-[15px] leading-snug text-paper-2 [overflow-wrap:anywhere]">{emission.learned}</p> : null}
      <Remarks label="Blockers" lines={emission.blockers} tone="text-oxblood-bright" />
      <Remarks label="Proof" lines={emission.proof} />
      <Remarks label="Findings" lines={emission.findings} />
      <Remarks label="Lessons" lines={emission.lessons} />
      {artifact.kind === 'text' ? (
        <div className="mt-2.5">
          <Body jobId={jobId} goalId={goalId} version={emittedAt} />
        </div>
      ) : null}
      {artifact.kind === 'files' ? (
        <div className="mt-2.5">
          <p className="annot">Files</p>
          {artifact.files.items.map((file) => (
            <Fold
              key={file.path}
              summary={
                <span className="flex items-baseline justify-between gap-3">
                  <Mono>{file.path}</Mono>
                  <Mono className="whitespace-nowrap text-line-soft">{bytes(file.bytes)}</Mono>
                </span>
              }
            >
              <Body jobId={jobId} goalId={goalId} path={file.path} version={emittedAt} />
            </Fold>
          ))}
          <Rest list={artifact.files} />
        </div>
      ) : null}
      {artifact.kind === 'none' ? <p className="mt-2 font-prose text-[13.5px] italic text-line-soft">{whyEmpty(artifact.reason)}</p> : null}
      <Link to="/jobs/$jobId" params={{ jobId }} search={{ goal: goalId }} className="annot mt-3 inline-block hover:text-brass-bright">
        See it in the tree →
      </Link>
    </div>
  );
}

function outline(artifact: Emission['artifact']): string {
  if (artifact.kind === 'text') return `text, ${bytes(artifact.bytes)}`;
  if (artifact.kind === 'files') return `${count(artifact.files.total)} ${artifact.files.total === 1 ? 'file' : 'files'}`;
  return 'a report only';
}

const EMPTY: Record<string, string> = {
  truncated: 'No artifact: the model’s answer was cut off.',
  refusal: 'No artifact: the model declined to write one.',
  'parse-drop': 'No artifact: nothing usable could be read out of the model’s answer.',
  'empty-response': 'No artifact: the model answered with nothing.',
};

function whyEmpty(reason: string | null): string {
  return EMPTY[reason ?? ''] ?? 'No artifact of its own, only this report.';
}
