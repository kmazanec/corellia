/**
 * One job, live: its goal tree on a plate, the trace beneath it, and the
 * inspector for whichever goal is selected (`?goal=` in the URL, so a
 * selection can be linked).
 */

import { Link, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { ToggleButton } from 'react-aria-components';

import { useJobEvents } from '../api/live';
import { useViewer } from '../api/me';
import { Crumbs } from '../components/Crumbs';
import { Figures, Panel, Plate } from '../components/Frame';
import { GoalTree } from '../components/GoalTree';
import { LinkMark } from '../components/LinkMark';
import { StateMark } from '../components/StateMark';
import { Trace } from '../components/Trace';
import { costSummary, type GoalTreeNode } from '../factory';
import { count, duration, usd } from '../lib/format';
import { orgStanding } from '../lib/standing';
import { useNow } from '../lib/use-now';
import { Inspector } from './Inspector';
import { JobKey } from './JobKey';
import { JobPullRequests } from './pull-request/JobPullRequests';
import { latestBrief, QueueNotice } from './QueueNotice';

export function JobView({ jobId, goal }: { jobId: string; goal: string | undefined }) {
  const live = useJobEvents(jobId);
  const viewer = useViewer();
  const navigate = useNavigate();
  const now = useNow(1_000);
  const [onlySelected, setOnlySelected] = useState(false);

  const spendByGoal = useMemo(() => {
    const by = costSummary(live.events.map((s) => s.event)).byGoal;
    return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.costUsd]));
  }, [live.events]);
  const eventBrief = useMemo(() => latestBrief(live.events, live.tree), [live.events, live.tree]);

  const select = (goalId: string | undefined) =>
    void navigate({ to: '/jobs/$jobId', params: { jobId }, search: goalId ? { goal: goalId } : {}, replace: true });

  const { tree, job } = live;
  const status = job?.status ?? tree?.state;
  if (!status) {
    return (
      <div className="flex flex-col gap-4">
        <Crumbs above={[<Link to="/">Jobs</Link>]} here={jobId} />
        <p className="font-prose italic text-paper-2">{live.missing ? `No job ${jobId} in the log or the queue.` : 'Reading the log…'}</p>
      </div>
    );
  }

  const title = tree?.title ?? job?.title ?? jobId;
  const startedAt = tree?.startedAt ?? job?.startedAt ?? now;
  const endedAt = tree?.endedAt ?? job?.endedAt ?? null;
  const elapsed = (endedAt ?? now) - startedAt;
  const brief = job?.queue?.brief ?? eventBrief;
  const orgId = job?.queue?.orgId;

  const trace = onlySelected && goal ? live.events.filter((s) => s.event.goalId === goal) : live.events;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Crumbs above={[<Link to="/">Jobs</Link>]} here={jobId} />
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-4">
          <h1 className="goal-title min-w-0 text-[clamp(20px,2.4vw,28px)] text-paper [overflow-wrap:anywhere]">{title}</h1>
          <div className="flex items-center gap-5">
            <LinkMark state={live.link} />
            <Link to="/jobs/$jobId/artifacts" params={{ jobId }} className="btn">
              Artifacts
            </Link>
          </div>
        </div>
      </div>

      <Figures
        items={[
          { label: 'State', value: <StateMark state={status} /> },
          { label: 'Worker', value: <span className="text-[12.5px]">{job?.queue ? (job.queue.workerId ?? job.queue.affinityWorkerId ?? '—') : 'local run'}</span> },
          ...(job && orgId && orgStanding(viewer, orgId).runsOrg ? [{ label: 'Model key', value: <JobKey job={job} /> }] : []),
          { label: 'Goals', value: tree ? count(countGoals(tree)) : '—' },
          { label: 'Events', value: count(live.events.length) },
          { label: 'Spend', value: usd(live.costUsd) },
          { label: endedAt ? 'Took' : 'Elapsed', value: duration(elapsed) },
        ]}
      />

      <QueueNotice jobId={jobId} job={job} status={status} brief={brief} now={now} />
      <JobPullRequests jobId={jobId} events={Number.isFinite(live.caughtUpAt) ? live.events : null} />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Plate title="Goal tree" number={`Job · ${jobId}`} caption="Each form is a goal: ( type ⟨title⟩ ⇒ result ). Select one to inspect it.">
            {tree ? (
              <GoalTree root={tree} spendByGoal={spendByGoal} selected={goal} onSelect={select} />
            ) : (
              <p className="py-6 text-center font-prose text-[15px] italic text-ink-soft">
                {status === 'queued' ? 'No goal received yet. The tree grows here once a worker takes the job.' : 'This job never started a tree.'}
              </p>
            )}
          </Plate>
          <Panel
            title="Trace"
            aside={
              <ToggleButton
                isSelected={onlySelected}
                onChange={setOnlySelected}
                isDisabled={!goal}
                className="annot cursor-pointer outline-none data-[disabled]:cursor-default data-[disabled]:opacity-40 data-[selected]:text-brass-bright data-[focus-visible]:text-brass"
              >
                {onlySelected ? '◉' : '○'} selected goal only
              </ToggleButton>
            }
          >
            <Trace jobId={jobId} events={trace} caughtUpAt={live.caughtUpAt} showGoal={!(onlySelected && goal)} />
          </Panel>
        </div>
        <div className="lg:sticky lg:top-5">
          {tree ? <Inspector jobId={jobId} goalId={goal} tree={tree} events={live.events} caughtUpAt={live.caughtUpAt} /> : null}
        </div>
      </div>
    </div>
  );
}

function countGoals(n: GoalTreeNode): number {
  return 1 + n.children.reduce((s, c) => s + countGoals(c), 0);
}
