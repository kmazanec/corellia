/** How each goal type does over a window, counted over the jobs this reader may see. */

import { Link } from '@tanstack/react-router';

import { useGoalTypeStats, WINDOWS, type StatsWindow } from '../api/stats';
import { Figures, Panel } from '../components/Frame';
import type { GoalTypeRecord } from '../factory';
import { count, percent, usd } from '../lib/format';

export function StatsView({ window }: { window: StatsWindow }) {
  const stats = useGoalTypeStats(window);
  const types = stats.data?.types ?? [];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-crest text-[22px] font-semibold tracking-[0.12em] text-paper">Goal types</h1>
          <p className="mt-1 max-w-[70ch] font-prose text-[15px] italic text-paper-2">
            How each kind of goal has done, over the jobs you can see. A goal counts in the window it started in.
          </p>
        </div>
        <WindowPicker window={window} />
      </div>
      {stats.error ? <p className="font-mono text-[12px] text-oxblood-bright">{stats.error.message}</p> : null}
      {stats.data ? (
        <>
          <Totals jobs={stats.data.jobs} types={types} />
          <Panel title="By type" aside={<span className="annot">{count(types.length)} types</span>}>
            {types.length === 0 ? <Empty window={window} /> : <Table types={types} />}
          </Panel>
          {types.length > 0 ? <Reading /> : null}
        </>
      ) : null}
    </div>
  );
}

function WindowPicker({ window }: { window: StatsWindow }) {
  return (
    <nav aria-label="Time window" className="flex border border-line/50">
      {Object.entries(WINDOWS).map(([key, label]) => (
        <Link
          key={key}
          to="/stats"
          search={{ window: key as StatsWindow }}
          replace
          aria-current={key === window ? 'true' : undefined}
          className={`border-r border-line/30 px-3 py-2 font-mono text-[11px] tracking-[0.06em] last:border-r-0 ${key === window ? 'bg-brass/20 text-brass-bright' : 'text-line-soft hover:text-brass-bright'}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

function Totals({ jobs, types }: { jobs: number; types: GoalTypeRecord[] }) {
  const sum = (of: 'runs' | 'finished' | 'firstTry' | 'blocked') => types.reduce((n, type) => n + type[of], 0);
  const priced = types.flatMap((type) => type.costUsd ?? []);
  return (
    <Figures
      items={[
        { label: 'Jobs', value: count(jobs) },
        { label: 'Goals run', value: count(sum('runs')) },
        { label: 'First try', value: percent(sum('firstTry'), sum('finished')), tone: 'text-moss-pale' },
        { label: 'Blocked', value: count(sum('blocked')), tone: 'text-oxblood-bright' },
        { label: 'Spend', value: priced.length > 0 ? usd(priced.reduce((a, b) => a + b, 0)) : '—' },
      ]}
    />
  );
}

function Table({ types }: { types: GoalTypeRecord[] }) {
  return (
    <div className="-mx-1 overflow-x-auto" tabIndex={0} role="region" aria-label="Goal types, scrolls sideways">
      <table className="ledger min-w-[640px]">
        <thead>
          <tr>
            <th scope="col">Goal type</th>
            <th scope="col" className="num">Runs</th>
            <th scope="col">First try</th>
            <th scope="col" className="num">Attempts</th>
            <th scope="col" className="num">Escalations</th>
            <th scope="col" className="num">Blocked</th>
            <th scope="col" className="num">Spend</th>
            <th scope="col" className="num">Per run</th>
          </tr>
        </thead>
        <tbody>
          {types.map((type) => (
            <tr key={type.goalType}>
              <th scope="row">{type.goalType}</th>
              <td className="num">{count(type.runs)}</td>
              <td>
                <FirstTry {...type} />
              </td>
              <td className="num">{count(type.attempts)}</td>
              <td className="num">{count(type.escalations)}</td>
              <td className={`num ${type.blocked > 0 ? '!text-oxblood-bright' : ''}`}>{count(type.blocked)}</td>
              <td className="num !text-paper">{usd(type.costUsd)}</td>
              <td className="num">{usd(type.costUsd === null ? null : type.costUsd / type.runs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The rate beside a bar of it, and the counts it comes from. */
function FirstTry({ firstTry, finished }: GoalTypeRecord) {
  if (finished === 0) return <span className="text-line-soft">none finished</span>;
  return (
    <span className="flex items-center gap-2.5">
      <span className="w-9 text-right tabular-nums text-paper">{percent(firstTry, finished)}</span>
      <span aria-hidden className="hidden h-[5px] w-16 flex-none bg-line/20 sm:block">
        <span className="block h-full bg-moss-bright" style={{ width: `${(100 * firstTry) / finished}%` }} />
      </span>
      <span className="whitespace-nowrap text-[10.5px] text-line-soft">
        {count(firstTry)} of {count(finished)}
      </span>
    </span>
  );
}

function Reading() {
  return (
    <dl className="grid max-w-[90ch] gap-x-4 gap-y-1.5 font-prose text-[14px] text-paper-2 sm:grid-cols-[110px_1fr]">
      <Term name="First try">Delivered in one attempt, with no failing verdict and no question asked, out of the goals that have ended.</Term>
      <Term name="Attempts">One for each goal, and one more for each repair, move up a tier, later round, and restart.</Term>
      <Term name="Escalations">Times a goal was moved to a stronger tier of model.</Term>
      <Term name="Blocked">Goals that ended with a blocker or are waiting on an answer.</Term>
      <Term name="Spend">A goal&rsquo;s own model calls. What its children spend counts under their types.</Term>
    </dl>
  );
}

function Term({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="annot pt-1">{name}</dt>
      <dd>{children}</dd>
    </>
  );
}

function Empty({ window }: { window: StatsWindow }) {
  return (
    <p className="py-8 text-center font-prose text-[16px] italic text-paper-2">
      {window === 'all' ? 'No goal has run yet in a job you can see.' : 'No goal started in this window. Try a longer one.'}
    </p>
  );
}
