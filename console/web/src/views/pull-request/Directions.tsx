/** Telling the factory to leave a pull request alone, or to go on with it, with more to spend if need be. */

import { useState } from 'react';

import { useFleet } from '../../api/live';
import { useViewer } from '../../api/me';
import { useResumePullRequest, useStopPullRequest, type PullRequest } from '../../api/pull-requests';
import { LineField } from '../../components/fields';
import { Confirm, Sheet, SheetForm } from '../../components/Sheet';
import { dollars, parseDollars } from '../../lib/money';
import { saidOf } from '../../lib/pull-request-words';
import { repoStanding } from '../../lib/standing';

const MOST_USD = 1000;

/** What the reader may tell the factory about it now, which is nothing once it has ended or without write access to its repo. */
export function Directions({ pullRequest }: { pullRequest: PullRequest }) {
  const { writes } = repoStanding(useViewer(), useFleet().data?.repos.find((row) => row.repo === pullRequest.repo)?.permission);
  const { turn } = saidOf(pullRequest);
  if (!writes || turn === 'over' || pullRequest.unwatched !== null) return null;
  const waits = turn === 'nobody' || pullRequest.standing?.is === 'stuck';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Resume pullRequest={pullRequest} waits={waits} />
      {turn === 'nobody' ? null : <Stop pullRequest={pullRequest} />}
    </div>
  );
}

function Stop({ pullRequest }: { pullRequest: PullRequest }) {
  return (
    <Confirm open="Leave it alone" openClass="btn" title={`Leave ${pullRequest.repo}#${pullRequest.number} alone`} use={() => useStopPullRequest(pullRequest)} vars={undefined} act="Leave it alone" acting="Telling it…">
      <p>The factory answers no more reviews and fixes no more checks on this pull request. A revision that has not started is withdrawn, and one that is running finishes.</p>
      <p>The pull request stays open on GitHub, and the factory can be told to go on with it later.</p>
    </Confirm>
  );
}

/** `waits` when the factory does nothing more until it is told to. */
function Resume({ pullRequest, waits }: { pullRequest: PullRequest; waits: boolean }) {
  const open = waits ? 'Resume' : 'Add dollars';
  return (
    <Sheet open={open} openClass={waits ? 'btn primary' : 'btn'} title={waits ? `Go on with ${pullRequest.repo}#${pullRequest.number}` : `More to spend on ${pullRequest.repo}#${pullRequest.number}`}>
      {(close) => <ResumeForm pullRequest={pullRequest} waits={waits} close={close} />}
    </Sheet>
  );
}

function ResumeForm({ pullRequest, waits, close }: { pullRequest: PullRequest; waits: boolean; close: () => void }) {
  const resume = useResumePullRequest(pullRequest);
  const [amount, setAmount] = useState('');
  const [tried, setTried] = useState(false);
  const parsed = amount.trim() === '' && waits ? { usd: null } : parseDollars(amount, { max: MOST_USD, zero: false });
  const { allowedUsd, leftUsd } = pullRequest.money;
  const submit = () => {
    setTried(true);
    if ('usd' in parsed) resume.mutate(parsed.usd, { onSuccess: close });
  };
  return (
    <SheetForm onSubmit={submit} doing={resume} act={waits ? 'Go on with it' : 'Add them'} acting="Telling it…">
      <p className="font-prose text-[15px] leading-snug text-ink">
        {waits ? 'The factory looks at it again now, and deals with what reviewers and checks have left open. ' : ''}
        {dollars(leftUsd)} is left of the {dollars(allowedUsd)} that may be spent on this pull request.
      </p>
      <LineField
        label={waits ? 'Dollars to add, if any' : 'Dollars to add'}
        unit="$"
        value={amount}
        onChange={(value) => {
          setAmount(value);
          resume.reset();
        }}
        autoFocus
        error={tried && 'error' in parsed ? parsed.error : undefined}
        hint="At most what the repo allows one job. The org's monthly cap still applies."
      />
    </SheetForm>
  );
}
