/** Accepting a proposal, with changes if any, or rejecting it, on the version that was read. */

import { useId, useState } from 'react';
import { Button, Form, Radio, RadioGroup, Label } from 'react-aria-components';

import type { useAcceptProposal, useRejectProposal, Proposal } from '../../api/proposals';
import { AreaField, LineField } from '../../components/fields';
import { Plate } from '../../components/Frame';
import { Sheet, SheetForm } from '../../components/Sheet';
import { dollars, parseDollars } from '../../lib/money';
import { draftOf, editsOf, isRefresh, rebased, whatChanged, type DecisionDraft, type DraftErrors, type Intent } from '../../lib/proposal-decision';
import { WhatChanged } from './WhatChanged';

const REASON_MAX = 1000;

interface Decisions {
  accept: ReturnType<typeof useAcceptProposal>;
  reject: ReturnType<typeof useRejectProposal>;
}

export function Decide({ latest, accept, reject, onAccepted }: Decisions & { latest: Proposal; onAccepted: (jobId: string) => void }) {
  const [read, setRead] = useState(latest);
  const [draft, setDraft] = useState(() => draftOf(latest));
  const [tried, setTried] = useState(false);
  const form = useId();
  const outcome = editsOf(read, draft);
  const errors = tried && 'errors' in outcome ? outcome.errors : {};
  const stale = latest.revision !== read.revision;
  const refused = accept.error ?? reject.error;

  const submit = () => {
    setTried(true);
    if (stale || accept.isPending || 'errors' in outcome) return;
    accept.mutate({ revision: read.revision, ...(outcome.edits ? { edits: outcome.edits } : {}) }, { onSuccess: (job) => onAccepted(job.jobId) });
  };
  const readAgain = () => {
    setDraft(rebased(draft, read, latest));
    setRead(latest);
    accept.reset();
    reject.reset();
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {stale ? <WhatChanged changes={whatChanged(read, latest)} onRead={readAgain} /> : null}
      <Plate title="What it would run" number={isRefresh(read) ? 'Its limits can be changed' : 'Change it if need be'}>
        <Form
          id={form}
          className="mt-3 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {isRefresh(read) ? null : <WorkFields draft={draft} onChange={setDraft} errors={errors} />}
          <LimitFields draft={draft} onChange={setDraft} errors={errors} />
          <p className="font-prose text-[15px] text-ink">{whatAcceptingDoes(read, draft)}</p>
          {refused ? (
            <p role="alert" className="font-mono text-[12px] text-oxblood [overflow-wrap:anywhere]">
              {refused.message}
            </p>
          ) : null}
          {stale ? <p className="font-prose text-[14px] italic text-ink-soft">First look at what changed, above.</p> : null}
        </Form>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button type="submit" form={form} className="btn primary" isPending={accept.isPending} isDisabled={stale}>
            {accept.isPending ? 'Queuing…' : 'Accept and queue it'}
          </Button>
          {stale ? null : (
            <Sheet open="Reject" openClass="btn on-paper" title="Reject this proposal">
              {(close) => <RejectForm revision={read.revision} reject={reject} close={close} />}
            </Sheet>
          )}
        </div>
      </Plate>
    </div>
  );
}

function whatAcceptingDoes({ repo, orgId }: Proposal, { ceiling }: DecisionDraft): string {
  const amount = parseDollars(ceiling, { max: Number.MAX_SAFE_INTEGER, zero: false });
  const most = 'usd' in amount ? `It may spend up to ${dollars(amount.usd)}` : "It may spend up to the repo's limit for one job";
  const owner = orgId === null || repo === null ? null : repo.split('/')[0];
  return `Accepting queues this as a job on ${repo ?? 'no repo'}, in your name. ${most}${owner ? `, counted against ${owner}'s spend` : ''}.`;
}

interface FieldsProps {
  draft: DecisionDraft;
  onChange: (next: DecisionDraft) => void;
  errors: DraftErrors;
}

function WorkFields({ draft, onChange, errors }: FieldsProps) {
  const bind = (field: 'title' | 'description' | 'constraints' | 'scope') => ({ value: draft[field], onChange: (value: string) => onChange({ ...draft, [field]: value }), error: errors[field] });
  return (
    <>
      <LineField label="Title" {...bind('title')} />
      <AreaField label="What should exist when it is done" rows={5} {...bind('description')} />
      <div className="grid gap-4 sm:grid-cols-2">
        <AreaField label="Constraints" hint="One a line." {...bind('constraints')} />
        <AreaField label="Scope" hint="Path prefixes the job may change, one a line. Empty means the whole repo." {...bind('scope')} />
      </div>
      <RadioGroup value={draft.intent} onChange={(intent) => onChange({ ...draft, intent: intent as Intent })}>
        <Label className="field-label">Intent</Label>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {(['production', 'spike', 'characterization'] as const).map((intent) => (
            <Radio key={intent} value={intent} className="radio">
              {intent}
            </Radio>
          ))}
        </div>
      </RadioGroup>
    </>
  );
}

function LimitFields({ draft, onChange, errors }: FieldsProps) {
  const bind = (field: 'ceiling' | 'attempts' | 'tokens' | 'toolCalls' | 'minutes') => ({ value: draft[field], onChange: (value: string) => onChange({ ...draft, [field]: value }), error: errors[field] });
  return (
    <>
      <LineField label="Most it may spend" unit="$" {...bind('ceiling')} />
      <div role="group" aria-label="Limits for each goal in it" className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <LineField label="Attempts" {...bind('attempts')} />
        <LineField label="Tokens" {...bind('tokens')} />
        <LineField label="Tool calls" {...bind('toolCalls')} />
        <LineField label="Minutes" {...bind('minutes')} />
      </div>
    </>
  );
}

function RejectForm({ revision, reject, close }: { revision: number; reject: Decisions['reject']; close: () => void }) {
  const [reason, setReason] = useState('');
  const length = reason.trim().length;
  return (
    <SheetForm
      onSubmit={() => reject.mutate({ revision, reason: reason.trim() }, { onSettled: close })}
      doing={{ isPending: reject.isPending, error: null }}
      ready={length > 0 && length <= REASON_MAX}
      act="Reject it"
      acting="Rejecting…"
    >
      <AreaField
        label="Why not"
        value={reason}
        onChange={setReason}
        autoFocus
        hint="Kept with the proposal, for whoever looks later."
        error={length > REASON_MAX ? `At most ${REASON_MAX} characters; this is ${length}.` : undefined}
      />
      <p className="font-prose text-[15px] text-ink">Nothing runs. The factory does not propose this again on the same evidence for 30 days.</p>
    </SheetForm>
  );
}
