import type { PullRequest } from '../../api/pull-requests';
import { safeHref } from '../../lib/safe-href';

/** A pull request by its repo and number, as a link to it on GitHub. */
export function OnGitHub({ pullRequest: { repo, number, url } }: { pullRequest: Pick<PullRequest, 'repo' | 'number' | 'url'> }) {
  const name = `${repo}#${number}`;
  const href = safeHref(url);
  if (href === null) return <span className="[overflow-wrap:anywhere]">{name}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-brass-bright [overflow-wrap:anywhere] underline decoration-brass/50 underline-offset-2 hover:decoration-brass-bright">
      {name}
    </a>
  );
}
