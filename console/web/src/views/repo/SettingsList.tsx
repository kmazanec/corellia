/** A repo's settings, for someone who may not change them. */

import type { ReactNode } from 'react';

import type { RegisteredRepo } from '../../api/repos';
import { Nothing } from '../../components/Answer';
import { Panel } from '../../components/Frame';
import { dollars } from '../../lib/money';
import { CAPTURE_SHAPES, draftOf } from '../../lib/repo-settings';

export function SettingsList({ repo }: { repo: RegisteredRepo }) {
  const { scripts, captures } = draftOf(repo);
  return (
    <Panel title="Settings for its jobs">
      <dl className="flex flex-col gap-4">
        <Part name="Branch work starts from">
          {repo.defaultBranch}
          {repo.defaultBranchPinned ? '' : ', the default on GitHub'}
        </Part>
        <Part name="Most one job may spend">{repo.ceilingUsd === null ? "the factory's own limit" : dollars(repo.ceilingUsd)}</Part>
        <Part name="Pull requests it opens">{repo.followPullRequests ? 'followed: it answers reviews and fixes failing checks' : 'left alone once they are open'}</Part>
        <Part name="Scripts a worker may run">{scripts.length === 0 ? 'none' : <Pairs pairs={scripts.map(({ name, entry }) => [name, entry])} />}</Part>
        <Part name="Captures">{captures.length === 0 ? 'none' : <Pairs pairs={captures.map(({ name, shape }) => [name, CAPTURE_SHAPES[shape]])} />}</Part>
      </dl>
      <div className="mt-4">
        <Nothing>An admin of {repo.slug} on GitHub can change these.</Nothing>
      </div>
    </Panel>
  );
}

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt className="annot">{name}</dt>
      <dd className="mt-1 font-mono text-[12.5px] text-paper [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function Pairs({ pairs }: { pairs: [string, string][] }) {
  return (
    <ul className="flex flex-col gap-1">
      {pairs.map(([name, what]) => (
        <li key={name}>
          {name} <span className="text-line-soft">{what}</span>
        </li>
      ))}
    </ul>
  );
}
