import type { ReactNode } from 'react';

import { Refusal } from '../api/client';

/** What was asked of the control plane, once it answers; until then that it is being read, or why it was refused. */
export function Answer<T>({ to, children }: { to: { data: T | undefined; error: Error | null }; children: (data: T) => ReactNode }) {
  if (to.data !== undefined) return children(to.data);
  if (to.error instanceof Refusal) return <p className="font-prose text-[15px] text-paper-2">{to.error.message}</p>;
  return to.error ? <Fault error={to.error} /> : <p className="annot">Reading…</p>;
}

export function Fault({ error }: { error: Error }) {
  return (
    <p role="alert" className="font-mono text-[12px] text-oxblood-bright [overflow-wrap:anywhere]">
      {error.message}
    </p>
  );
}

export function Nothing({ children }: { children: ReactNode }) {
  return <p className="font-prose text-[14px] italic text-line-soft">{children}</p>;
}
