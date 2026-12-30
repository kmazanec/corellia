/** Which model key an org's jobs run on, and the keys it has stored. */

import { useRef, useState } from 'react';

import { useBilling } from '../../api/billing';
import { useAllowHouseKey, useModelKeys, useRemoveModelKey, useSetModelKey, type ModelKey, type ModelKeys, type ModelProvider } from '../../api/model-keys';
import type { Org } from '../../api/orgs';
import { Answer, Nothing } from '../../components/Answer';
import { LineField, SecretField } from '../../components/fields';
import { Panel } from '../../components/Frame';
import { Mark, type Tone } from '../../components/Mark';
import { Confirm, Sheet, SheetForm } from '../../components/Sheet';
import { ago, when } from '../../lib/format';
import { keyInUse, nextJobs, type KeyInUse } from '../../lib/key-in-use';
import { PROVIDER_NAME } from '../../lib/model-key-name';
import type { OrgStanding } from '../../lib/standing';
import { useNow } from '../../lib/use-now';

const PROVIDERS: Record<ModelProvider, { name: string; use: string }> = {
  openrouter: { name: PROVIDER_NAME.openrouter, use: 'Every job needs this one.' },
  anthropic: { name: PROVIDER_NAME.anthropic, use: 'Optional. For models this factory calls at Anthropic directly.' },
};

const STATUS: Record<ModelKey['status'], { tone: Tone; label: string; fix: ((provider: string) => string) | null }> = {
  valid: { tone: 'good', label: 'Works', fix: null },
  invalid: { tone: 'bad', label: 'Refused', fix: (provider) => `${provider} says this key is invalid or revoked. No new job can start until you replace or remove it.` },
  'out-of-credit': {
    tone: 'bad',
    label: 'Out of credit',
    fix: (provider) => `No new job can start until you add credit at ${provider}. The key is checked again when the next job is commissioned.`,
  },
  forbidden: { tone: 'bad', label: 'Not allowed', fix: (provider) => `${provider} does not let this key call models. No new job can start until you replace it with one that may.` },
};

export function ModelKeysPanel({ org, standing }: { org: Org; standing: OrgStanding }) {
  return (
    <Panel title="Model keys">
      {standing.runsOrg ? <Keys org={org} standing={standing} /> : <Nothing>An admin of {org.login} settles which model key its jobs run on.</Nothing>}
    </Panel>
  );
}

/** What the panel's parts work out consequences from. */
interface KeyFacts extends ModelKeys {
  paymentReady: boolean;
}

function Keys({ org, standing }: { org: Org; standing: OrgStanding }) {
  const keys = useModelKeys(org.id);
  const billing = useBilling(org.id);
  return (
    <Answer to={keys}>
      {(stored) => {
        const facts: KeyFacts = { ...stored, paymentReady: billing.data?.status === 'ready' };
        return (
          <div className="flex flex-col gap-4">
            <p className="font-prose text-[15px] text-paper">{nextJobs(org.login, inUse(facts))}</p>
            <ul className="flex flex-col">
              {(Object.keys(PROVIDERS) as ModelProvider[]).map((provider) => (
                <li key={provider} className="border-t border-line/20 py-3">
                  <KeyRow org={org} provider={provider} facts={facts} />
                </li>
              ))}
            </ul>
            {standing.factoryAdmin ? <HouseKey org={org} facts={facts} /> : null}
          </div>
        );
      }}
    </Answer>
  );
}

const inUse = ({ keys, houseKeyAllowed, paymentReady }: KeyFacts, without?: ModelProvider): KeyInUse =>
  keyInUse({ providers: keys.map((key) => key.provider).filter((provider) => provider !== without), houseKeyAllowed, paymentReady });

const onFactoryKey = (key: KeyInUse) => key === 'free' || key === 'billed';

function KeyRow({ org, provider, facts }: { org: Org; provider: ModelProvider; facts: KeyFacts }) {
  const now = useNow(60_000);
  const { name, use } = PROVIDERS[provider];
  const stored = facts.keys.find((key) => key.provider === provider);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h4 className="flex flex-wrap items-baseline gap-x-3 font-mono text-[13px] text-paper">
          {name}
          {stored ? (
            <span className="text-[11.5px] text-line-soft [overflow-wrap:anywhere]">
              <span className="sr-only">ends in </span>…{stored.last4}
              {stored.label ? ` · ${stored.label}` : ''}
            </span>
          ) : null}
        </h4>
        <div className="flex gap-2">
          <Sheet open={stored ? 'Replace' : 'Add'} openLabel={`${stored ? 'Replace' : 'Add'} the ${name} key`} title={`${stored ? 'Replace' : 'Add'} ${org.login}'s ${name} key`}>
            {(close) => <KeyForm org={org} provider={provider} facts={facts} close={close} />}
          </Sheet>
          {stored ? <RemoveKey org={org} provider={provider} facts={facts} /> : null}
        </div>
      </div>
      {stored ? (
        <>
          <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <Mark tone={STATUS[stored.status].tone}>{STATUS[stored.status].label}</Mark>
            <span className="font-mono text-[10.5px] text-line-soft">
              checked {ago(stored.checkedAt, now)} · saved by {stored.setBy}, {when(stored.setAt)}
            </span>
          </p>
          {STATUS[stored.status].fix ? <p className="font-prose text-[14px] text-paper">{STATUS[stored.status].fix?.(name)}</p> : null}
        </>
      ) : (
        <Nothing>{provider === 'openrouter' && onFactoryKey(inUse(facts)) ? `Add one to run ${org.login}'s new jobs on it instead.` : use}</Nothing>
      )}
    </div>
  );
}

function KeyForm({ org, provider, facts, close }: { org: Org; provider: ModelProvider; facts: KeyFacts; close: () => void }) {
  const { name } = PROVIDERS[provider];
  const key = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState('');
  const save = useSetModelKey(org.id, provider, () => ({ key: key.current?.value.trim() ?? '', label: label.trim() }));
  const others = facts.keys.filter((stored) => stored.provider !== provider);
  const replacing = others.length < facts.keys.length;

  const saved = () => {
    if (key.current) key.current.value = '';
    close();
  };
  return (
    <SheetForm onSubmit={() => save.mutate(undefined, { onSuccess: saved })} doing={save} act="Save the key" acting={`Checking with ${name}…`}>
      <div className="flex flex-col gap-2 font-prose text-[15px] leading-snug text-ink">
        {provider === 'openrouter' ? (
          <p>{`${org.login}'s new jobs run on this key, and OpenRouter charges its owner. ${replacing ? 'Jobs that are running keep the key they started with.' : ''}`}</p>
        ) : null}
        {provider !== 'openrouter' && !facts.keys.some((stored) => stored.provider === 'openrouter') ? (
          <p>{`${org.login} has no OpenRouter key. With only an ${name} key, none of its jobs can start.`}</p>
        ) : null}
      </div>
      <SecretField label={`${name} API key`} input={key} hint={`Checked with ${name}, then stored encrypted. Nobody can read it back: only its last four characters are shown.`} />
      <LineField label="Label, if you want one" value={label} onChange={setLabel} hint="To tell keys apart. Do not put the key here." />
    </SheetForm>
  );
}

function RemoveKey({ org, provider, facts }: { org: Org; provider: ModelProvider; facts: KeyFacts }) {
  const { name } = PROVIDERS[provider];
  return (
    <Confirm
      open="Remove"
      openLabel={`Remove the ${name} key`}
      title={`Remove ${org.login}'s ${name} key`}
      use={() => useRemoveModelKey(org.id)}
      vars={provider}
      act="Remove the key"
      acting="Removing…"
      dangerous
    >
      <p>Once it is removed: {nextJobs(org.login, inUse(facts, provider))}</p>
      <p>Jobs that are running keep this key until they end. Removing it here does not revoke it at {name}.</p>
    </Confirm>
  );
}

/** Whether the org runs on the operator's key at the operator's expense. */
function HouseKey({ org, facts }: { org: Org; facts: KeyFacts }) {
  const allowed = facts.houseKeyAllowed;
  const hasOwn = facts.keys.length > 0;
  return (
    <div className="flex flex-col gap-1.5 border-t border-line/40 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h4 className="font-mono text-[13px] text-paper">The factory&rsquo;s key, free</h4>
        <Confirm
          open={allowed ? 'Stop' : 'Allow'}
          openLabel={allowed ? "Stop free use of the factory's key" : "Allow free use of the factory's key"}
          title={allowed ? `Stop paying for ${org.login}` : `Pay for ${org.login}`}
          use={() => useAllowHouseKey(org.id)}
          vars={!allowed}
          act={allowed ? 'Stop' : 'Allow it'}
          acting="Saving…"
          dangerous={allowed}
        >
          {allowed ? (
            <>
              <p>From now on: {nextJobs(org.login, inUse({ ...facts, houseKeyAllowed: false }))}</p>
              <p>Jobs that are running finish on the factory&rsquo;s key.</p>
            </>
          ) : (
            <>
              <p>
                {org.login}&rsquo;s jobs may run on the factory&rsquo;s model key, and whoever runs the factory pays for all of it.
                {hasOwn ? ` Nothing changes while ${org.login} has a key of its own.` : ''}
              </p>
              <p>To limit what that can cost, set the monthly cap on the factory&rsquo;s key under Spend.</p>
            </>
          )}
        </Confirm>
      </div>
      <Nothing>
        {allowed ? `The factory pays for ${org.login}'s jobs${hasOwn ? `, once ${org.login} has no key of its own` : ''}.` : `${org.login} may not use it for free.`} Only a factory admin sees and changes
        this.
      </Nothing>
    </div>
  );
}
