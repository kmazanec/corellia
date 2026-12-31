/** Whether an org pays to run on the operator's model key, and at what price (ADR-063). */

import type { ReactNode } from 'react';
import { Button } from 'react-aria-components';

import { useAcceptMarkup, useBilling, useBillingPortal, useCheckout, type OrgBilling } from '../../api/billing';
import type { Org } from '../../api/orgs';
import { useSpend } from '../../api/spend';
import { Answer, Fault, Nothing } from '../../components/Answer';
import { Panel } from '../../components/Frame';
import { Mark, type Tone } from '../../components/Mark';
import { Confirm } from '../../components/Sheet';
import { dollars } from '../../lib/money';
import type { OrgStanding } from '../../lib/standing';

const STATUS: Record<OrgBilling['status'], { tone: Tone; label: string }> = {
  unset: { tone: 'off', label: 'Not set up' },
  ready: { tone: 'good', label: 'Ready' },
  stopped: { tone: 'bad', label: 'On hold' },
};

export function BillingPanel({ org, standing }: { org: Org; standing: OrgStanding }) {
  const billing = useBilling(org.id);
  const status = billing.data && STATUS[billing.data.status];
  return (
    <Panel title="Billing" aside={status ? <Mark tone={status.tone}>{status.label}</Mark> : null}>
      <Answer to={billing}>{(data) => (data.status === 'unset' ? <NotSetUp org={org} standing={standing} billing={data} /> : <SetUp org={org} standing={standing} billing={data} />)}</Answer>
    </Panel>
  );
}

interface Part {
  org: Org;
  standing: OrgStanding;
  billing: OrgBilling;
}

const Say = ({ children }: { children: ReactNode }) => <p className="font-prose text-[15px] text-paper">{children}</p>;

function NotSetUp({ org, standing, billing: { offeredMarkupPercent: offered } }: Part) {
  const cap = useSpend(org.id).data?.org.capUsd;
  if (offered === null) {
    return <Nothing>The factory has not set a price for its model key yet, so {org.login} cannot pay for it. A factory admin sets the price.</Nothing>;
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <Say>
        {org.login} can run its jobs on the factory&rsquo;s model key and pay for what they use: the model provider&rsquo;s price plus {offered}%. An org with a key of its own is not charged.
      </Say>
      {!standing.runsOrg ? <Nothing>An admin of {org.login} can set this up.</Nothing> : null}
      {standing.runsOrg && cap === null ? <Nothing>First cap what {org.login} may spend in a month, under Spend. The bill can then never pass it.</Nothing> : null}
      {standing.runsOrg && typeof cap === 'number' ? (
        <Confirm open="Set up payment" openClass="btn primary" title={`Pay for ${org.login}'s jobs`} use={() => useCheckout(org.id)} vars={offered} act="Agree and enter a payment method" acting="Opening the payment page…">
          <p>
            You agree that {org.login} pays the model provider&rsquo;s price plus {offered}% for each job it runs on the factory&rsquo;s key. It is billed once a month, and never more than its spend cap, now {dollars(cap)}.
          </p>
          <p>You enter the payment method on the payment provider&rsquo;s own page, and come back here afterwards. This console never sees it.</p>
        </Confirm>
      ) : null}
    </div>
  );
}

function SetUp({ org, standing, billing }: Part) {
  const { status, reason, pays, markupPercent: agreed, offeredMarkupPercent: offered, chargedUsd } = billing;
  return (
    <div className="flex flex-col items-start gap-3">
      {status === 'stopped' ? (
        <Say>
          {org.login} cannot run jobs on the factory&rsquo;s key, because {reason}. {standing.runsOrg ? 'You can put that right on the payment page.' : `An admin of ${org.login} can put that right.`}
        </Say>
      ) : (
        <Say>
          {pays
            ? `${org.login}'s jobs run on the factory's key, and it pays for what they use.`
            : `Nothing is charged for new jobs now, because ${org.login} has a key of its own or may use the factory's for free.`}
        </Say>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 font-mono text-[12px] text-line-soft">
        <dt>Charged this month</dt>
        <dd className="text-paper">{dollars(chargedUsd)}</dd>
        <dt>Agreed price</dt>
        <dd className="text-paper">provider&rsquo;s price plus {agreed ?? 0}%</dd>
      </dl>
      {offered !== null && offered !== agreed ? <NewMarkup org={org} standing={standing} agreed={agreed ?? 0} offered={offered} /> : null}
      {standing.runsOrg ? <Portal orgId={org.id} act={status === 'stopped' ? 'Fix the payment' : 'Payment method and invoices'} /> : null}
    </div>
  );
}

function NewMarkup({ org, standing, agreed, offered }: { org: Org; standing: OrgStanding; agreed: number; offered: number }) {
  return (
    <div className="flex flex-col items-start gap-2 border-l-2 border-brass pl-3">
      <Say>
        The factory now asks the provider&rsquo;s price plus {offered}%. {org.login} goes on paying plus {agreed}% until an admin accepts.
      </Say>
      {standing.runsOrg ? (
        <Confirm open={`Accept ${offered}%`} title={`Accept a markup of ${offered}%`} use={() => useAcceptMarkup(org.id)} vars={offered} act={`Accept ${offered}%`} acting="Accepting…">
          <p>
            Jobs that start from now on cost {org.login} the provider&rsquo;s price plus {offered}%, {offered > agreed ? 'up' : 'down'} from {agreed}%. Jobs that are running keep the old price.
          </p>
        </Confirm>
      ) : null}
    </div>
  );
}

function Portal({ orgId, act }: { orgId: string; act: string }) {
  const portal = useBillingPortal(orgId);
  return (
    <>
      <Button className="btn" onPress={() => portal.mutate()} isPending={portal.isPending}>
        {portal.isPending ? 'Opening the payment page…' : act}
      </Button>
      {portal.error ? <Fault error={portal.error} /> : null}
    </>
  );
}
