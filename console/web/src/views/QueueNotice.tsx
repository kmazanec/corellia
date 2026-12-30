/**
 * What the operator can do or needs to know about the job's place in the
 * queue: answer a park, see why a queued job is waiting and cancel it, see an
 * answer waiting to resume, or read why a job stopped.
 */

import { useState, type ReactNode } from 'react';
import { Button, Form, Label, TextArea, TextField } from 'react-aria-components';

import { useAnswer, useCancel } from '../api/commands';
import type { StoredEvent } from '../api/live';
import type { GoalTreeNode, Job } from '../factory';
import { duration, when } from '../lib/format';

export interface Brief {
  question: string;
  options: string[];
  deadline: number;
}

type Queue = NonNullable<Job['queue']>;

export function QueueNotice({ jobId, job, status, brief, now }: { jobId: string; job: Job | undefined; status: string; brief: Brief | null; now: number }) {
  const q = job?.queue;
  if (status === 'parked' && brief) return <ParkedNotice jobId={jobId} queue={q ?? null} brief={brief} now={now} />;
  if (status === 'queued' && q) return <QueuedNotice jobId={jobId} queue={q} />;
  if (q?.detail && (status === 'failed' || status === 'blocked' || status === 'interrupted' || status === 'cancelled')) {
    return (
      <Notice tone={status === 'cancelled' ? 'line' : 'oxblood'} label={status}>
        <p className="mt-1.5 font-prose text-[15px] text-paper-2">{q.detail}</p>
      </Notice>
    );
  }
  return null;
}

/** The brief the job is parked on, if its root is parked. */
export function latestBrief(events: StoredEvent[], tree: GoalTreeNode | null): Brief | null {
  if (tree?.state !== 'parked') return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!.event;
    if (e.type === 'parked') return { question: e.brief.question, options: e.brief.options, deadline: e.at + e.brief.deadlineMs };
  }
  return null;
}

const TONES = {
  teal: { box: 'border-teal/70 bg-teal/10', label: '!text-teal-bright' },
  oxblood: { box: 'border-oxblood/70 bg-oxblood/10', label: '!text-oxblood-bright' },
  line: { box: 'border-line/50 bg-ground-2/60', label: '' },
} as const;

function Notice({ tone, label, children }: { tone: keyof typeof TONES; label: string; children: ReactNode }) {
  return (
    <div className={`border px-5 py-4 ${TONES[tone].box}`} role="status">
      <p className={`annot ${TONES[tone].label}`}>{label}</p>
      {children}
    </div>
  );
}

function ParkedNotice({ jobId, queue, brief, now }: { jobId: string; queue: Queue | null; brief: Brief; now: number }) {
  return (
    <Notice tone="teal" label="Awaiting operator">
      <p className="mt-1.5 font-prose text-[17px] text-paper">{brief.question}</p>
      <Deadline at={brief.deadline} now={now} repo={queue?.repo ?? null} />
      {queue ? (
        <AnswerForm jobId={jobId} options={brief.options} />
      ) : (
        <p className="mt-3 font-prose text-[13px] italic text-line-soft">
          This run came from the single-process daemon, not the queue. Answer it through the daemon's front door:{' '}
          <code className="font-mono not-italic text-paper-2">POST /intents/:id/answer</code>.
        </p>
      )}
    </Notice>
  );
}

/**
 * How long the question stays open, what happens then, and who may answer it.
 * The countdown is for the eye only: the notice is a live region, and a screen
 * reader would announce it at every tick.
 */
function Deadline({ at, now, repo }: { at: number; now: number; repo: string | null }) {
  const left = at - now;
  const time = <time dateTime={new Date(at).toISOString()} className="whitespace-nowrap">{when(at)}</time>;
  return (
    <p className="mt-1 font-prose text-[14px] text-paper-2">
      {left > 0 ? (
        <>
          Answer by {time}
          <span aria-hidden className="tabular-nums">
            {' '}
            ({duration(left)} left)
          </span>
          , or the job ends as blocked.
        </>
      ) : (
        <>The time to answer ran out at {time}. The job ends as blocked when a worker next looks.</>
      )}
      {repo ? (
        <>
          {' '}
          Anyone who can write to <span className="font-mono text-[12.5px]">{repo}</span> may answer.
        </>
      ) : null}
    </p>
  );
}

function AnswerForm({ jobId, options }: { jobId: string; options: string[] }) {
  const [text, setText] = useState('');
  const answer = useAnswer(jobId);
  return (
    <Form
      className="mt-3 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) answer.mutate(text.trim());
      }}
    >
      {options.length ? (
        <div className="flex flex-wrap gap-2">
          {options.map((o) => (
            <Button
              key={o}
              onPress={() => setText(o)}
              className={`border px-2.5 py-1 font-mono text-[11.5px] outline-none transition-colors data-[focus-visible]:outline-1 data-[focus-visible]:outline-teal-bright ${
                text === o ? 'border-teal-bright bg-teal/25 text-paper' : 'border-teal/50 text-teal-bright data-[hovered]:bg-teal/15'
              }`}
            >
              {o}
            </Button>
          ))}
        </div>
      ) : null}
      <TextField value={text} onChange={setText} aria-label="Answer">
        <Label className="annot mb-1.5 block">Answer</Label>
        <TextArea
          rows={2}
          className="w-full border border-teal/50 bg-ground/60 px-3 py-2 font-prose text-[15px] text-paper outline-none placeholder:text-line-soft/60 data-[focused]:border-teal-bright"
          placeholder="Pick an option above or write your own."
        />
      </TextField>
      {answer.error ? <p className="font-mono text-[12px] text-oxblood-bright" role="alert">{answer.error.message}</p> : null}
      <Button type="submit" className="btn primary self-start" isDisabled={!text.trim() || answer.isPending}>
        {answer.isPending ? 'Sending…' : 'Send answer'}
      </Button>
    </Form>
  );
}

function QueuedNotice({ jobId, queue: { answer, waiting } }: { jobId: string; queue: Queue }) {
  const cancel = useCancel(jobId);
  return (
    <Notice tone={answer === null ? 'line' : 'teal'} label={answer === null ? 'Queued' : 'Answer sent'}>
      {answer === null ? null : <p className="mt-1.5 font-prose text-[15px] text-paper [overflow-wrap:anywhere]">“{answer}”</p>}
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-3">
        {waiting ? (
          <p className="min-w-0 flex-1 basis-[300px] font-prose text-[15px] text-paper-2 [overflow-wrap:anywhere]">
            <span className="text-paper">{waiting.explanation}</span> {waiting.remedy}
          </p>
        ) : null}
        {answer === null ? (
          <Button className="btn" onPress={() => cancel.mutate()} isDisabled={cancel.isPending}>
            {cancel.isPending ? 'Cancelling…' : 'Cancel job'}
          </Button>
        ) : null}
      </div>
      {cancel.error ? <p className="mt-2 font-mono text-[12px] text-oxblood-bright" role="alert">{cancel.error.message}</p> : null}
    </Notice>
  );
}
