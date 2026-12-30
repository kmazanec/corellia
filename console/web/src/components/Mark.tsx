import type { ReactNode } from 'react';

const TONES = {
  good: { glyph: '✓', className: 'text-moss-pale' },
  waiting: { glyph: '◇', className: 'text-brass-bright' },
  bad: { glyph: '✗', className: 'text-oxblood-bright' },
  off: { glyph: '—', className: 'text-line-soft' },
} as const;
export type Tone = keyof typeof TONES;

/** How something stands, as a glyph and a word, so that it never rests on colour alone. */
export function Mark({ tone, children }: { tone: Tone; children: ReactNode }) {
  const { glyph, className } = TONES[tone];
  return (
    <span className={`inline-flex items-baseline gap-2 font-mono text-[10.5px] uppercase tracking-[0.12em] ${className}`}>
      <span aria-hidden>{glyph}</span>
      <span>{children}</span>
    </span>
  );
}
