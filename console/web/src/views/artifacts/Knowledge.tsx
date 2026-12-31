/** What the job wrote down about the repo, and what it read of earlier jobs' notes. */

import { Nothing } from '../../components/Answer';
import { Panel } from '../../components/Frame';
import type { JobArtifacts } from '../../factory';
import { Fold, Mono, Remarks, Rest } from './parts';

type Entry = JobArtifacts['knowledge']['artifacts']['items'][number];

const FRESHNESS: Record<Entry['freshness'], { label: string; className: string; title: string }> = {
  fresh: { label: 'fresh', className: 'text-moss-pale', title: 'The files it describes had not changed when this job last looked' },
  'stale-validated': { label: 'rechecked', className: 'text-brass-bright', title: 'The files had changed, and it still held' },
  invalid: { label: 'out of date', className: 'text-oxblood-bright', title: 'The files had changed, and it no longer held' },
};

export function KnowledgePanel({ knowledge: { artifacts, regions } }: { knowledge: JobArtifacts['knowledge'] }) {
  return (
    <Panel title="Knowledge of the repo">
      {artifacts.items.length + regions.items.length === 0 ? <Nothing>This job neither wrote nor read any.</Nothing> : null}
      <ul className="flex flex-col divide-y divide-line/20">
        {artifacts.items.map((entry) => (
          <li key={`${entry.origin}:${entry.category}`}>{entry.written ? <Fold summary={<EntryLine entry={entry} />}><Written written={entry.written} /></Fold> : <div className="py-1.5 pl-5"><EntryLine entry={entry} /></div>}</li>
        ))}
        {regions.items.map((region) => (
          <li key={region.region}>
            <Fold
              summary={
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <Mono className="text-paper">{region.region}</Mono>
                  <Mono className="text-line-soft">{region.facts.total === 1 ? '1 fact' : `${region.facts.total} facts`} at {region.sha.slice(0, 7)}</Mono>
                </span>
              }
            >
              <ul className="flex flex-col gap-2">
                {region.facts.items.map((fact, i) => (
                  <li key={i} className="[overflow-wrap:anywhere]">
                    <p className="font-prose text-[14px] leading-snug text-paper-2">{fact.claim}</p>
                    <Mono className="text-[10.5px] text-line-soft">
                      {fact.confidence} confidence · {fact.anchors.join(', ')}
                    </Mono>
                  </li>
                ))}
              </ul>
              <Rest list={region.facts} />
            </Fold>
          </li>
        ))}
      </ul>
      <Rest list={artifacts} />
      <Rest list={regions} />
      {artifacts.items.length > 0 ? <p className="mt-3 font-prose text-[13px] italic text-line-soft">Freshness is as of the last time this job looked.</p> : null}
    </Panel>
  );
}

function EntryLine({ entry }: { entry: Entry }) {
  const { label, className, title } = FRESHNESS[entry.freshness];
  return (
    <span className="flex flex-wrap items-baseline justify-between gap-x-3">
      <span>
        <Mono className="text-paper">{entry.category}</Mono> <Mono className="text-line-soft">{entry.origin === 'written' ? 'written' : 'read'} at {entry.sha.slice(0, 7)}</Mono>
      </span>
      <span title={title} className={`font-mono text-[10.5px] uppercase tracking-[0.1em] ${className}`}>
        {label}
      </span>
    </span>
  );
}

function Written({ written }: { written: NonNullable<Entry['written']> }) {
  return (
    <>
      <p className="font-prose text-[14.5px] leading-snug text-paper-2 [overflow-wrap:anywhere]">{written.summary}</p>
      <p className="mt-1">
        <Mono className="text-[10.5px] text-line-soft">
          {written.confidence} confidence · {written.status}
        </Mono>
      </p>
      <Remarks label="Where to look" lines={written.pointers} />
    </>
  );
}
