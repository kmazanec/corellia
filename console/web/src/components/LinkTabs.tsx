import type { ReactNode } from 'react';

/** A row of links to the same page seen another way. Each link takes {@link tabClass}. */
export function LinkTabs({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav aria-label={label} className="flex border border-line/50">
      {children}
    </nav>
  );
}

export const tabClass = (current: boolean): string =>
  `border-r border-line/30 px-3 py-2 font-mono text-[11px] tracking-[0.06em] last:border-r-0 ${current ? 'bg-brass/20 text-brass-bright' : 'text-line-soft hover:text-brass-bright'}`;
