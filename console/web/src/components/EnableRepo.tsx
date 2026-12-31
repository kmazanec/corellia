import { useEnableRepo } from '../api/repos';
import { Confirm } from './Sheet';

/** Start taking jobs for a repo, once told what that lets happen. */
export function EnableRepo({ repo, openClass }: { repo: string; openClass?: string }) {
  return (
    <Confirm open="Enable" openLabel={`Enable ${repo}`} openClass={openClass} title={`Enable ${repo}`} use={useEnableRepo} vars={repo} act="Enable it" acting="Enabling…">
      <WhatEnablingDoes owner={repo.split('/')[0] ?? repo} />
    </Confirm>
  );
}

export function WhatEnablingDoes({ owner }: { owner: string }) {
  return (
    <>
      <p>Anyone who can write to the repo on GitHub can then start jobs on it. Jobs push branches and open pull requests, and what they spend counts as {owner}&rsquo;s.</p>
      <p>A disabled repo keeps the settings it had. A new one, or one that was removed, runs none of its own scripts until an admin declares them.</p>
    </>
  );
}
