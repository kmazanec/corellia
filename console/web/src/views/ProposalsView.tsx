/** Work the factory proposes to do, each waiting for a person or decided (ADR-055). */

import { Link } from '@tanstack/react-router';

import { PROPOSAL_STATES, useProposals, type Proposal, type ProposalState } from '../api/proposals';
import { Answer, Nothing } from '../components/Answer';
import { PageHead, Panel } from '../components/Frame';
import { LinkTabs, tabClass } from '../components/LinkTabs';
import { ago } from '../lib/format';
import { decidedBy, KINDS, SOURCES } from '../lib/proposal-words';
import { useNow } from '../lib/use-now';

const NONE: Record<ProposalState, string> = {
  open: 'Nothing waits for a decision in the repos you can see.',
  approved: 'None has been accepted yet.',
  rejected: 'None has been rejected yet.',
};

export function ProposalsView({ state }: { state: ProposalState }) {
  const proposals = useProposals(state);
  return (
    <div className="flex flex-col gap-6">
      <PageHead title="Proposals" aside={<StateTabs state={state} />}>
        Work the factory would like to do, from what jobs found, GitHub, and the backlog. It waits for a person, unless the operator lets that kind of work start by itself.
      </PageHead>
      <Panel title={PROPOSAL_STATES[state]} aside={<span className="annot">{proposals.data ? proposals.data.length : '…'}</span>}>
        <Answer to={proposals}>{(all) => (all.length === 0 ? <Nothing>{NONE[state]}</Nothing> : <ProposalList proposals={all} />)}</Answer>
      </Panel>
    </div>
  );
}

function StateTabs({ state }: { state: ProposalState }) {
  return (
    <LinkTabs label="Which proposals">
      {Object.entries(PROPOSAL_STATES).map(([key, label]) => (
        <Link key={key} to="/proposals" search={{ state: key as ProposalState }} replace aria-current={key === state ? 'true' : undefined} className={tabClass(key === state)}>
          {label}
        </Link>
      ))}
    </LinkTabs>
  );
}

function ProposalList({ proposals }: { proposals: Proposal[] }) {
  const now = useNow(30_000);
  return (
    <ul className="flex flex-col">
      {proposals.map((proposal) => (
        <li key={proposal.id} className="border-b border-line/20 last:border-b-0">
          <Link to="/proposals/$proposalId" params={{ proposalId: proposal.id }} className="flex flex-col gap-1 px-1 py-3 hover:bg-brass/5">
            <span className="goal-title text-[16px] text-paper [overflow-wrap:anywhere]">{proposal.title}</span>
            <span className="font-mono text-[10.5px] text-line-soft [overflow-wrap:anywhere]">
              {proposal.repo ?? 'no repo'} · {KINDS[proposal.kind]} · {SOURCES[proposal.source]} · {ago(proposal.filedAt, now)}
            </span>
            <Why proposal={proposal} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Why({ proposal: { decision, heldBecause } }: { proposal: Proposal }) {
  if (decision === null) return heldBecause ? <span className="font-prose text-[14px] text-paper-2">It {heldBecause}.</span> : null;
  return (
    <span className="font-prose text-[14px] text-paper-2">
      By {decidedBy(decision.by)}
      {decision.reason ? `: ${decision.reason}` : ''}
    </span>
  );
}
