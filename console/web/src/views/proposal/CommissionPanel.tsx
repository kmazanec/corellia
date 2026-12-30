import type { Proposal } from '../../api/proposals';
import { Panel } from '../../components/Frame';
import { commissionParts } from '../../lib/proposal-decision';

/** What a proposal would run, or did, for someone who is not deciding it. */
export function CommissionPanel({ proposal }: { proposal: Proposal }) {
  return (
    <Panel title={proposal.state === 'open' ? 'What it would run' : 'What was proposed'}>
      <dl className="flex flex-col gap-4">
        {Object.entries(commissionParts(proposal)).map(([part, value]) =>
          value === '' ? null : (
            <div key={part}>
              <dt className="annot">{part}</dt>
              <dd className="mt-1 whitespace-pre-line font-prose text-[15px] text-paper [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ),
        )}
      </dl>
    </Panel>
  );
}
