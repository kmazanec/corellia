/** Small pieces every section of the artifact browser is made of. */

import type { ReactNode } from 'react';
import { Button, Disclosure, DisclosurePanel } from 'react-aria-components';

import { count } from '../../lib/format';

export function Nothing({ children }: { children: ReactNode }) {
  return <p className="font-prose text-[14px] italic text-line-soft">{children}</p>;
}

/** Says how much of a list was left out, when any was. */
export function Rest({ list }: { list: { items: unknown[]; total: number } }) {
  const left = list.total - list.items.length;
  return left > 0 ? <p className="annot mt-2">{count(left)} more not shown</p> : null;
}

/** A line that opens to show more. What is inside is mounted, and fetched, only once it is open. */
export function Fold({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <Disclosure className="group min-w-0">
      {({ isExpanded }) => (
        <>
          <Button
            slot="trigger"
            className="flex w-full min-w-0 cursor-pointer items-baseline gap-2.5 py-1.5 text-left outline-none data-[hovered]:bg-brass/5 data-[focus-visible]:outline-1 data-[focus-visible]:outline-brass-bright"
          >
            <span aria-hidden className="w-2.5 flex-none font-mono text-[10px] text-brass">
              {isExpanded ? '▾' : '▸'}
            </span>
            <span className="min-w-0 flex-1">{summary}</span>
          </Button>
          <DisclosurePanel className="min-w-0">{isExpanded ? <div className="pb-3 pl-5">{children}</div> : null}</DisclosurePanel>
        </>
      )}
    </Disclosure>
  );
}

/** Lines a goal wrote beside its artifact, under a heading; nothing when there are none. */
export function Remarks({ label, lines, tone = 'text-paper-2' }: { label: string; lines: string[]; tone?: string }) {
  if (lines.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="annot mb-1">{label}</p>
      <ul className={`flex flex-col gap-1 font-prose text-[14px] leading-snug ${tone}`}>
        {lines.map((line, i) => (
          <li key={i} className="border-l border-line/40 pl-2.5 [overflow-wrap:anywhere]">
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Mono({ children, className = 'text-paper-2' }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono text-[11.5px] [overflow-wrap:anywhere] ${className}`}>{children}</span>;
}
