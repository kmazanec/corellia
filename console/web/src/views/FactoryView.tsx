/** What only a factory admin settles: the price of the factory's model key, and usage that has not been billed (ADR-063). */

import { Link } from '@tanstack/react-router';
import { useState } from 'react';

import { useFactoryBilling, useOfferMarkup, type FactoryBilling } from '../api/billing';
import { useViewer } from '../api/me';
import { useOrgs } from '../api/orgs';
import { Answer, Nothing } from '../components/Answer';
import { LineField } from '../components/fields';
import { PageHead, Panel } from '../components/Frame';
import { Sheet, SheetForm } from '../components/Sheet';
import { count, when } from '../lib/format';
import { dollars, parsePercent, typed } from '../lib/money';

const MARKUP_MAX_PERCENT = 1000;

export function FactoryView() {
  const { factoryAdmin } = useViewer();
  if (!factoryAdmin) return <Nothing>Only a factory admin can see this page.</Nothing>;
  return (
    <div className="flex flex-col gap-6">
      <PageHead title="Factory">What orgs pay to run on the factory&rsquo;s model key, and usage that has not reached a bill.</PageHead>
      <Billing />
    </div>
  );
}

function Billing() {
  const billing = useFactoryBilling();
  return (
    <Answer to={billing}>
      {(data) => (
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
          <Markup offered={data.markupPercent} />
          <Waiting {...data.waiting} />
          {data.unconfirmed.length > 0 ? <Unconfirmed usage={data.unconfirmed} /> : null}
        </div>
      )}
    </Answer>
  );
}

function Markup({ offered }: { offered: number | null }) {
  return (
    <Panel
      title="Markup on offer"
      aside={
        <Sheet open={offered === null ? 'Set it' : 'Change'} openLabel={`${offered === null ? 'Set' : 'Change'} the markup`} title="The markup orgs are offered">
          {(close) => <MarkupForm offered={offered} close={close} />}
        </Sheet>
      }
    >
      <p className="font-prose text-[15px] text-paper">
        {offered === null ? 'None yet, so no org can set up payment.' : `The model provider's price plus ${offered}%. An org that pays keeps the markup it agreed to until one of its admins accepts this one.`}
      </p>
    </Panel>
  );
}

function MarkupForm({ offered, close }: { offered: number | null; close: () => void }) {
  const offer = useOfferMarkup();
  const [text, setText] = useState(typed(offered));
  const [tried, setTried] = useState(false);
  const markup = parsePercent(text, { max: MARKUP_MAX_PERCENT });
  return (
    <SheetForm onSubmit={() => ('percent' in markup ? offer.mutate(markup.percent, { onSuccess: close }) : setTried(true))} doing={offer} act="Offer it" acting="Saving…">
      <LineField
        label="Percent added to the model provider's price"
        value={text}
        onChange={setText}
        placeholder="20"
        autoFocus
        error={tried && 'error' in markup ? markup.error : undefined}
        hint={'percent' in markup ? `A job that costs $1.00 at the provider is billed at ${dollars(1 + markup.percent / 100)}.` : undefined}
      />
      <p className="font-prose text-[15px] text-ink">
        Orgs that set up payment from now on agree to this. Orgs that already pay go on at the markup they agreed to until one of their admins accepts the new one.
      </p>
    </SheetForm>
  );
}

function Waiting({ count: reports, usd, lastError }: FactoryBilling['waiting']) {
  return (
    <Panel title="Waiting to be billed">
      {reports === 0 ? (
        <Nothing>Nothing. The payment provider has taken every job&rsquo;s usage.</Nothing>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="font-prose text-[15px] text-paper">
            {dollars(usd)} from {count(reports)} {reports === 1 ? 'job' : 'jobs'} has not reached the payment provider. The factory keeps sending it.
          </p>
          {lastError ? <p className="font-mono text-[12px] text-oxblood-bright [overflow-wrap:anywhere]">Last refusal: {lastError}</p> : null}
        </div>
      )}
    </Panel>
  );
}

function Unconfirmed({ usage }: { usage: FactoryBilling['unconfirmed'] }) {
  const orgs = useOrgs().data ?? [];
  return (
    <Panel title="Unconfirmed" className="min-w-0 xl:col-span-2" aside={<span className="annot">{count(usage.length)}</span>}>
      <p className="mb-3 max-w-[80ch] font-prose text-[15px] text-paper">
        The payment provider never answered for these, so it may or may not have billed them. They are not sent again, because that could bill an org twice. Compare each customer&rsquo;s usage at the provider, then settle it as
        the deployment guide says under &ldquo;Usage Stripe has not confirmed&rdquo;.
      </p>
      <div className="-mx-1 overflow-x-auto" tabIndex={0} role="region" aria-label="Unconfirmed usage, scrolls sideways">
        <table className="ledger min-w-[760px]">
          <thead>
            <tr>
              <th scope="col">Id at the provider</th>
              <th scope="col">Org</th>
              <th scope="col">Customer</th>
              <th scope="col">Job</th>
              <th scope="col" className="num">Amount</th>
              <th scope="col">Sent</th>
            </tr>
          </thead>
          <tbody>
            {usage.map(({ id, orgId, customerId, jobId, usd, sentAt }) => (
              <tr key={id}>
                <th scope="row">{id}</th>
                <td>
                  <Link to="/orgs/$orgId" params={{ orgId }} className="hover:text-brass-bright">
                    {orgs.find((org) => org.id === orgId)?.login ?? orgId}
                  </Link>
                </td>
                <td>{customerId}</td>
                <td>
                  <Link to="/jobs/$jobId" params={{ jobId }} className="hover:text-brass-bright">
                    {jobId}
                  </Link>
                </td>
                <td className="num">{dollars(usd)}</td>
                <td>{when(sentAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
