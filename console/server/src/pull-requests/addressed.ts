/** What a comment says to the factory (ADR-066): whether it is addressed to it, and whether it tells it to stop or go on. */

import type { Direction } from '../factory.js';

const ADDRESS = /^\s*\/corellia(?![\w-])[ \t]*/i;
const DIRECTION = /^(stop|resume)[ \t.!]*(?:\n|$)/i;

export interface Spoken {
  isAddressed: boolean;
  action: Direction['action'] | null;
  /** The rest. */
  text: string;
}

/** `/corellia` at its start addresses it; `stop` or `resume` alone on that line directs it. */
export function spokenIn(body: string): Spoken {
  const address = ADDRESS.exec(body);
  if (address === null) return { isAddressed: false, action: null, text: withoutBlankEnds(body) };
  const said = body.slice(address[0].length);
  const direction = DIRECTION.exec(said);
  const action = (direction?.[1]?.toLowerCase() ?? null) as Direction['action'] | null;
  return { isAddressed: true, action, text: withoutBlankEnds(said.slice(direction?.[0].length ?? 0)) };
}

const withoutBlankEnds = (text: string): string => text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
