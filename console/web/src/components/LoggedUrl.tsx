import { safeHref } from '../lib/safe-href';

/** A URL out of a job's log: a link when it is safe to follow, and its text either way. */
export function LoggedUrl({ url }: { url: string }) {
  const href = safeHref(url);
  if (href === null) return <span className="text-line-soft [overflow-wrap:anywhere]">{url}</span>;
  // The text is the parsed address, so what is read is where the link goes.
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-brass-bright [overflow-wrap:anywhere] underline decoration-brass/50 underline-offset-2 hover:decoration-brass-bright">
      {href}
    </a>
  );
}
