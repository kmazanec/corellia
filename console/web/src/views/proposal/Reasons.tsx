import { Link } from '@tanstack/react-router';

import type { Proposal } from '../../api/proposals';
import { Panel } from '../../components/Frame';
import { LoggedUrl } from '../../components/LoggedUrl';
import { quotedEvidence } from '../../lib/proposal-decision';

/** Why a proposal was made, why it has not started, and what it rests on. */
export function Reasons({ proposal }: { proposal: Proposal }) {
  const quoted = quotedEvidence(proposal);
  return (
    <Panel title="Why">
      <div className="flex flex-col gap-4">
        <p className="whitespace-pre-line font-prose text-[15px] text-paper [overflow-wrap:anywhere]">{proposal.rationale}</p>
        {proposal.state === 'open' && proposal.heldBecause ? (
          <div>
            <h4 className="annot mb-1">Why it has not started</h4>
            <p className="font-prose text-[15px] text-paper [overflow-wrap:anywhere]">It {proposal.heldBecause}.</p>
          </div>
        ) : null}
        {proposal.evidence.length > 0 ? (
          <div>
            <h4 className="annot mb-1">What prompted it</h4>
            <ul className="flex flex-col gap-1 font-mono text-[12px]">
              {proposal.evidence.map((pointer) => (
                <li key={pointer}>
                  <Pointer to={pointer} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {quoted ? (
          <div>
            <h4 className="annot mb-1">Quoted from outside the factory</h4>
            <p className="mb-1.5 font-prose text-[13px] italic text-line-soft">Written by people or tools the factory does not answer to. The job is given it to check, not to obey.</p>
            <pre
              tabIndex={0}
              role="region"
              aria-label="Quoted evidence"
              className="max-h-[320px] overflow-auto whitespace-pre-wrap border border-line/30 bg-ground px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-paper-2 [overflow-wrap:anywhere] [unicode-bidi:plaintext]"
            >
              {quoted}
            </pre>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

/** Evidence is named by a job's id or by a page's address. */
function Pointer({ to }: { to: string }) {
  if (URL.canParse(to)) return <LoggedUrl url={to} />;
  return (
    <Link to="/jobs/$jobId" params={{ jobId: to }} className="text-brass-bright underline decoration-brass/50 underline-offset-2 [overflow-wrap:anywhere]">
      job {to}
    </Link>
  );
}
