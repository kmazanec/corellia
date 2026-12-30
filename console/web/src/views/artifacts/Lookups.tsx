/** What the job looked up outside the repo, with the page each value was read from. */

import { Nothing } from '../../components/Answer';
import { LoggedUrl } from '../../components/LoggedUrl';
import { Panel } from '../../components/Frame';
import type { JobArtifacts } from '../../factory';
import { bytes, when } from '../../lib/format';
import { Mono, Rest } from './parts';

type Lookups = JobArtifacts['lookups'];
type Lookup = Lookups['facts']['items'][number];

const STANDING: Record<Lookup['standing'], { label: string; className: string }> = {
  current: { label: 'current', className: 'text-moss-pale' },
  stale: { label: 'not rechecked lately', className: 'text-brass-bright' },
  unreachable: { label: 'source unreachable', className: 'text-brass-bright' },
  changed: { label: 'source no longer says so', className: 'text-oxblood-bright' },
};

const RECHECK: Record<string, string> = {
  unchanged: 'its page has not changed',
  'still-cited': 'its page changed and still says so',
  changed: 'its page no longer says so',
  unreachable: 'its page could not be read',
};

export function LookupsPanel({ lookups: { facts, rechecked, downloads } }: { lookups: Lookups }) {
  return (
    <Panel title="Looked up outside">
      {facts.total + rechecked.total + downloads.total === 0 ? <Nothing>Nothing was looked up or downloaded.</Nothing> : null}
      <ul className="flex flex-col gap-4">
        {facts.items.map((fact) => (
          <li key={fact.id}>
            <FactEntry fact={fact} />
          </li>
        ))}
      </ul>
      <Rest list={facts} />
      {rechecked.items.length > 0 ? (
        <Group label="Checked again from earlier jobs">
          {rechecked.items.map(({ id, outcome, detail }) => (
            <li key={id} title={detail}>
              <Mono className="text-paper">{id}</Mono>: <span className="font-prose text-[14px] text-paper-2">{RECHECK[outcome] ?? outcome}</span>
            </li>
          ))}
        </Group>
      ) : null}
      <Rest list={rechecked} />
      {downloads.items.length > 0 ? (
        <Group label="Downloaded into the repo">
          {downloads.items.map((file) => (
            <li key={file.path} className="font-mono text-[11.5px]">
              <Mono className="text-paper">{file.path}</Mono> <Mono className="text-line-soft">{bytes(file.bytes)}</Mono>
              <br />
              <LoggedUrl url={file.url} />
              <br />
              <Mono className="text-[10px] text-line-soft">sha256 {file.sha256}</Mono>
            </li>
          ))}
        </Group>
      ) : null}
      <Rest list={downloads} />
    </Panel>
  );
}

function FactEntry({ fact }: { fact: Lookup }) {
  const { label, className } = STANDING[fact.standing];
  return (
    <div className="[overflow-wrap:anywhere]">
      <p className="font-prose text-[15px] leading-snug text-paper">{fact.claim}</p>
      <p className="mt-0.5">
        <Mono className="text-brass-bright">{fact.value}</Mono> <span className={`ml-1 font-mono text-[10px] uppercase tracking-[0.1em] ${className}`}>{label}</span>
      </p>
      {fact.excerpt ? <blockquote className="mt-1 border-l border-line/40 pl-2.5 font-prose text-[13.5px] italic text-paper-2">{fact.excerpt}</blockquote> : null}
      <p className="mt-1 font-mono text-[11px]">
        <LoggedUrl url={fact.url} />
      </p>
      <p className="mt-0.5 font-mono text-[10px] text-line-soft">
        read {when(fact.retrievedAt)} · {fact.confidence} confidence
      </p>
    </div>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mt-4">
      <p className="annot mb-1.5">{label}</p>
      <ul className="flex flex-col gap-2">{children}</ul>
    </div>
  );
}
