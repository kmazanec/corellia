/** One proposal: why it was made, what it would run, and the decision on it (ADR-055). */

import { Link, useNavigate } from '@tanstack/react-router';

import { useFleet } from '../api/live';
import { useViewer } from '../api/me';
import { PROPOSAL_STATES, useAcceptProposal, useProposal, useRejectProposal, type Proposal } from '../api/proposals';
import { Answer, Fault, Nothing } from '../components/Answer';
import { Crumbs } from '../components/Crumbs';
import { PageHead } from '../components/Frame';
import { Mark, type Tone } from '../components/Mark';
import { when } from '../lib/format';
import { decidedBy, KINDS, SOURCES } from '../lib/proposal-words';
import { repoStanding } from '../lib/standing';
import { CommissionPanel } from './proposal/CommissionPanel';
import { Decide } from './proposal/Decide';
import { Reasons } from './proposal/Reasons';

const TONES: Record<Proposal['state'], Tone> = { open: 'waiting', approved: 'good', rejected: 'off' };

export function ProposalView({ proposalId }: { proposalId: string }) {
  const proposal = useProposal(proposalId);
  return (
    <div className="flex flex-col gap-6">
      <Answer to={proposal}>{(found) => <ProposalPage proposal={found} />}</Answer>
    </div>
  );
}

function ProposalPage({ proposal }: { proposal: Proposal }) {
  const navigate = useNavigate();
  const repos = useFleet().data?.repos;
  const { writes } = repoStanding(useViewer(), repos?.find((row) => row.repo === proposal.repo)?.permission);
  // Held here, so that what a decision came to stays on the page when someone else's came first.
  const accept = useAcceptProposal(proposal.id);
  const reject = useRejectProposal(proposal.id);
  const refused = accept.error ?? reject.error;
  const open = proposal.state === 'open';
  return (
    <>
      <div className="flex flex-col gap-2">
        <Crumbs above={[<Link to="/proposals">Proposals</Link>]} here={proposal.id} />
        <PageHead title={proposal.title} aside={<Mark tone={TONES[proposal.state]}>{PROPOSAL_STATES[proposal.state]}</Mark>}>
          For {proposal.repo ?? 'no repo'}: {KINDS[proposal.kind]}, {SOURCES[proposal.source]}, {when(proposal.filedAt)}.
        </PageHead>
      </div>
      {proposal.decision ? <Decided {...proposal.decision} /> : null}
      {refused && !open ? <Fault error={refused} /> : null}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Reasons proposal={proposal} />
        {open && writes ? (
          <Decide latest={proposal} accept={accept} reject={reject} onAccepted={(jobId) => void navigate({ to: '/jobs/$jobId', params: { jobId } })} />
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            <CommissionPanel proposal={proposal} />
            {open && repos ? <Nothing>Only someone who can write to {proposal.repo ?? 'its repo'} on GitHub can accept or reject this.</Nothing> : null}
          </div>
        )}
      </div>
    </>
  );
}

function Decided({ by, at, reason, jobId }: NonNullable<Proposal['decision']>) {
  return (
    <p className="border-l-2 border-line pl-3 font-prose text-[15px] text-paper">
      {jobId ? 'Accepted' : 'Rejected'} by {decidedBy(by)}, {when(at)}
      {reason ? `: ${reason}` : '.'}
      {jobId ? (
        <>
          {' '}
          <Link to="/jobs/$jobId" params={{ jobId }} className="text-brass-bright underline underline-offset-2">
            See the job
          </Link>
        </>
      ) : null}
    </p>
  );
}
