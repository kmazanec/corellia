/** What an org has spent this month, and the caps that stop it (ADR-063). */

import { useState } from 'react';

import { useBilling } from '../../api/billing';
import { useViewer } from '../../api/me';
import type { Org } from '../../api/orgs';
import { useSetCap, useSpend, type Capped, type OrgSpend } from '../../api/spend';
import { Answer } from '../../components/Answer';
import { LineField } from '../../components/fields';
import { Panel } from '../../components/Frame';
import { Confirm, Sheet, SheetForm } from '../../components/Sheet';
import { capEffect, dollars, parseDollars, typed, type SpendLine } from '../../lib/money';
import type { OrgStanding } from '../../lib/standing';

const CAP_MAX_USD = 1_000_000;
const NOTHING_SPENT: SpendLine = { capUsd: null, spentUsd: 0, reservedUsd: 0 };

export function SpendPanel({ org, standing }: { org: Org; standing: OrgStanding }) {
  const spend = useSpend(org.id);
  return (
    <Panel title="Spend" aside={spend.data ? <span className="annot">{monthOf(spend.data.period.start)}, UTC</span> : null}>
      <Answer to={spend}>{(data) => <Lines org={org} standing={standing} spend={data} />}</Answer>
    </Panel>
  );
}

const monthOf = (start: number): string => new Date(start).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function Lines({ org, standing, spend }: { org: Org; standing: OrgStanding; spend: OrgSpend }) {
  const you = useViewer().user?.login;
  // An org that is billed must keep a cap, so that its bill has a limit.
  const billed = (useBilling(org.id).data?.status ?? 'unset') !== 'unset';
  const { houseKey, users } = spend;
  const showHouseKey = standing.factoryAdmin || houseKey.capUsd !== null || houseKey.spentUsd + houseKey.reservedUsd > 0;
  return (
    <div className="flex flex-col gap-1">
      <ul className="flex flex-col">
        <Line name={`All of ${org.login}'s jobs`} line={spend.org} cap={standing.runsOrg ? { org, capped: { on: 'org' }, keep: billed } : null} />
        {showHouseKey ? (
          <Line
            name="Of that, on the factory's key"
            note="At the model provider's price. A factory admin sets this cap."
            line={houseKey}
            cap={standing.factoryAdmin ? { org, capped: { on: 'house-key' } } : null}
          />
        ) : null}
        {users.map(({ login, ...line }) => (
          <Line key={login} name={login === you ? `${login} (you)` : login} line={line} cap={standing.runsOrg ? { org, capped: { on: 'user', login } } : null} />
        ))}
      </ul>
      {standing.runsOrg ? (
        <div className="border-t border-line/20 pt-3">
          <Sheet open="Cap one person" title={`Cap what one person spends for ${org.login}`}>
            {(close) => <PersonCapForm org={org} users={users} close={close} />}
          </Sheet>
        </div>
      ) : null}
    </div>
  );
}

interface CapControls {
  org: Org;
  capped: Capped;
  /** The cap may be changed but not lifted. */
  keep?: boolean;
}

function Line({ name, note, line, cap }: { name: string; note?: string; line: SpendLine; cap: CapControls | null }) {
  const { capUsd, spentUsd, reservedUsd } = line;
  return (
    <li className="flex flex-col gap-1.5 border-b border-line/20 py-3 first:pt-0 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="font-mono text-[13px] text-paper [overflow-wrap:anywhere]">{name}</span>
        {cap ? <CapButtons name={name} line={line} {...cap} /> : null}
      </div>
      <p className="flex flex-wrap gap-x-5 gap-y-0.5 font-mono text-[11.5px] tabular-nums text-line-soft">
        <span>
          <b className="font-medium text-paper">{dollars(spentUsd)}</b> spent
        </span>
        {reservedUsd > 0 ? <span>{dollars(reservedUsd)} held for running jobs</span> : null}
        <span>{capUsd === null ? 'no cap' : `cap ${dollars(capUsd)}`}</span>
      </p>
      {capUsd === null || capUsd === 0 ? null : <Meter {...line} capUsd={capUsd} />}
      {capUsd !== null && capUsd - spentUsd <= 0 ? <p className="font-prose text-[14px] text-paper">{capEffect(capUsd, line)}</p> : null}
      {note ? <p className="font-prose text-[13px] italic text-line-soft">{note}</p> : null}
    </li>
  );
}

/** The figures above it, drawn; a reader who cannot see it has missed nothing. */
function Meter({ capUsd, spentUsd, reservedUsd }: { capUsd: number; spentUsd: number; reservedUsd: number }) {
  const share = (usd: number) => `${Math.min(100, (100 * usd) / capUsd)}%`;
  return (
    <span aria-hidden className="relative block h-[5px] overflow-hidden bg-line/20">
      <span className="absolute inset-y-0 left-0 bg-line/60" style={{ width: share(spentUsd + reservedUsd) }} />
      <span className={`absolute inset-y-0 left-0 ${spentUsd >= capUsd ? 'bg-oxblood-bright' : 'bg-brass'}`} style={{ width: share(spentUsd) }} />
    </span>
  );
}

const WHOSE: Record<Capped['on'], (login: string) => string> = {
  org: (login) => `${login}'s jobs`,
  'house-key': (login) => `${login}'s jobs on the factory's key`,
  user: (login) => login,
};

function CapButtons({ name, line, org, capped, keep = false }: CapControls & { name: string; line: SpendLine }) {
  const whose = WHOSE[capped.on](capped.on === 'user' ? capped.login : org.login);
  return (
    <div className="flex gap-2">
      <Sheet open={line.capUsd === null ? 'Set a cap' : 'Change'} openLabel={`${line.capUsd === null ? 'Set a cap' : 'Change the cap'}: ${name}`} title={`Cap what ${whose} spend${capped.on === 'user' ? 's' : ''}`}>
        {(close) => <CapForm org={org} capped={capped} line={line} close={close} />}
      </Sheet>
      {line.capUsd === null || keep ? null : (
        <Confirm open="Lift" openLabel={`Lift the cap: ${name}`} title={`Lift the cap on ${whose}`} use={() => useSetCap(org.id)} vars={{ capped, capUsd: null }} act="Lift the cap" acting="Lifting…" dangerous>
          <p>
            {capped.on === 'user' ? `${capped.login} can then spend as much as ${org.login}'s own cap allows.` : `Nothing here will then limit what ${whose} spend in a month.`} Each job keeps its own ceiling.
          </p>
          <p>{capped.on === 'house-key' ? 'Whoever runs the factory pays for this.' : 'Whoever owns the model key in use pays for this.'}</p>
        </Confirm>
      )}
    </div>
  );
}

function CapForm({ org, capped, line, close }: { org: Org; capped: Capped; line: SpendLine; close: () => void }) {
  const setCap = useSetCap(org.id);
  const amount = useCapAmount(line);
  return (
    <SheetForm onSubmit={() => amount.whenRight((capUsd) => setCap.mutate({ capped, capUsd }, { onSuccess: close }))} doing={setCap} act="Set the cap" acting="Saving…">
      {amount.field}
    </SheetForm>
  );
}

/** A cap for someone who may have commissioned nothing yet, so is on no line to press. */
function PersonCapForm({ org, users, close }: { org: Org; users: OrgSpend['users']; close: () => void }) {
  const setCap = useSetCap(org.id);
  const [login, setLogin] = useState('');
  const name = login.trim().replace(/^@/, '');
  const amount = useCapAmount(users.find((user) => user.login.toLowerCase() === name.toLowerCase()) ?? NOTHING_SPENT);
  return (
    <SheetForm
      onSubmit={() => amount.whenRight((capUsd) => setCap.mutate({ capped: { on: 'user', login: name }, capUsd }, { onSuccess: close }))}
      doing={setCap}
      ready={name !== ''}
      act="Set the cap"
      acting="Saving…"
    >
      <LineField label="GitHub login" value={login} onChange={setLogin} placeholder="octocat" autoFocus />
      {amount.field}
    </SheetForm>
  );
}

/** The amount field of a cap, saying what the cap would do as it is typed. */
function useCapAmount(line: SpendLine) {
  const [text, setText] = useState(typed(line.capUsd));
  const [tried, setTried] = useState(false);
  const amount = parseDollars(text, { max: CAP_MAX_USD, zero: true });
  return {
    whenRight: (then: (usd: number) => void) => ('usd' in amount ? then(amount.usd) : setTried(true)),
    field: (
      <LineField
        label="Most in a calendar month"
        unit="$"
        value={text}
        onChange={setText}
        placeholder="250"
        error={tried && 'error' in amount ? amount.error : undefined}
        hint={`${'usd' in amount ? capEffect(amount.usd, line) : 'A cap of $0 stops all spend.'} Jobs that are running keep the ceiling they started with.`}
      />
    ),
  };
}
