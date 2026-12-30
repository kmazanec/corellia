/**
 * What the console sends of one event. An event can hold whole files, a
 * transcript, or a script's output, and a job has thousands of them, so one over
 * {@link EVENT_MAX_BYTES} goes out with its longest strings cut, each saying so and
 * how long it was. Whoever wants the rest asks for that one event whole.
 *
 * What a browser derives from events still comes out right: the ids that join
 * goals into a tree, every number, and every event itself are kept, and a list
 * that had to be cut says how long it was.
 *
 * Only what leaves the server is cut. Whatever the server derives, it derives from
 * the event as the log has it.
 */

import type { FactoryEvent } from '../factory.js';
import type { StoredEvent } from './event-source.js';

/** The largest event sent whole, as JSON in UTF-8. */
export const EVENT_MAX_BYTES = 16 * 1024;

export interface Shortened {
  /** Size of the whole event, as JSON. */
  bytes: number;
  /** For each list that was cut, by its path in the event (`manifest.files`), how many items it has. */
  lists: Record<string, number>;
}

export interface WireEvent extends StoredEvent {
  /** Present when `event` is not all of it. */
  shortened?: Shortened;
}

/** How far to cut. Each step is tried only when the one before it leaves the event too large. */
interface Cut {
  string: number;
  items: number;
  /** For the maps a model or a commission filled in, whose size and depth nothing else limits. */
  keys: number;
  depth: number;
}

const ANY = Number.POSITIVE_INFINITY;
const CUTS: readonly Cut[] = [
  { string: 4_000, items: ANY, keys: ANY, depth: ANY },
  { string: 1_000, items: ANY, keys: ANY, depth: ANY },
  { string: 1_000, items: 100, keys: ANY, depth: ANY },
  { string: 250, items: 100, keys: ANY, depth: ANY },
  { string: 250, items: 20, keys: 40, depth: 6 },
  // What is left is a few times the limit at the very most, and every member an event of
  // its type has is still there, if only empty, so whatever reads the event still can.
  { string: 100, items: 5, keys: 40, depth: 3 },
];

/** Members that join one goal to another, or an event to its goal. The longest id a route takes is 2,000 characters. */
const IDS = new Set(['goalId', 'id', 'parentId', 'childId', 'treeId', 'jobId']);
const ID_MAX = 2_000;

/** The cut form of each large event, and null for one that goes whole: a stream replays the same events to every reader. */
const known = new WeakMap<FactoryEvent, Pick<WireEvent, 'event' | 'shortened'> | null>();

export function wireEvent({ seq, event }: StoredEvent): WireEvent {
  let cut = known.get(event);
  if (cut === undefined) {
    const bytes = sizeOf(event);
    cut = bytes <= EVENT_MAX_BYTES ? null : shorten(event, bytes);
    known.set(event, cut);
  }
  return cut === null ? { seq, event } : { seq, ...cut };
}

const sizeOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

function shorten(event: FactoryEvent, bytes: number): Pick<WireEvent, 'event' | 'shortened'> {
  let result!: { event: FactoryEvent; shortened: Shortened };
  for (const cut of CUTS) {
    // The last cut is taken whatever it comes to.
    const copying: Copying = { cut, lists: {}, room: cut === CUTS.at(-1) ? ANY : EVENT_MAX_BYTES };
    result = { event: copy(event, copying, '', 0) as FactoryEvent, shortened: { bytes, lists: copying.lists } };
    if (copying.room >= 0 && sizeOf(result) <= EVENT_MAX_BYTES) break;
  }
  return result;
}

interface Copying {
  cut: Cut;
  lists: Shortened['lists'];
  /** Characters left before the copy is sure to be too large, and is given up: a huge event is not copied whole at every step. */
  room: number;
}

/** `value` within the cut. `path` is null inside a list, whose own lists are not counted one by one. */
function copy(value: unknown, copying: Copying, path: string | null, depth: number): unknown {
  const { cut, lists } = copying;
  if (typeof value === 'string') {
    const kept = cutString(value, cut.string);
    copying.room -= kept.length;
    return kept;
  }
  copying.room -= 1;
  if (typeof value !== 'object' || value === null) return value;
  const tooDeep = depth >= cut.depth;
  if (Array.isArray(value)) {
    const kept: unknown[] = [];
    const end = tooDeep ? 0 : Math.min(value.length, cut.items);
    if (path !== null && end < value.length) lists[path] = value.length;
    for (let i = 0; i < end && copying.room >= 0; i++) kept.push(copy(value[i], copying, null, depth + 1));
    return kept;
  }
  if (tooDeep) return {};
  const kept: [string, unknown][] = [];
  for (const [key, member] of Object.entries(value)) {
    if (kept.length >= cut.keys || copying.room < 0) break;
    if (key.length > cut.string) continue;
    copying.room -= key.length;
    const isId = typeof member === 'string' && IDS.has(key) && member.length <= ID_MAX;
    const at = path === null ? null : path === '' ? key : `${path}.${key}`;
    kept.push([key, isId ? member : copy(member, copying, at, depth + 1)]);
  }
  return Object.fromEntries(kept);
}

function cutString(value: string, max: number): string {
  if (value.length <= max) return value;
  // Never through the middle of a character that takes two places.
  const end = /[\ud800-\udbff]/.test(value[max - 1]!) ? max - 1 : max;
  return `${value.slice(0, end)}… [shortened: ${value.length.toLocaleString('en-US')} characters in all]`;
}

/** The most one answer holds of a list of events. */
const PAGE_MAX_BYTES = 4 * 1024 * 1024;

export interface EventPage {
  events: WireEvent[];
  /** Whether some were left out after the last one here. */
  more: boolean;
}

/** The first of `stored`, as they are sent: at most `limit`, and no more than one answer holds, but always one if there is one. */
export function eventPage(stored: readonly StoredEvent[], limit = ANY): EventPage {
  const events: WireEvent[] = [];
  let room = PAGE_MAX_BYTES;
  for (const s of stored) {
    if (events.length >= limit) break;
    const wired = wireEvent(s);
    room -= sizeOf(wired);
    if (room < 0 && events.length > 0) break;
    events.push(wired);
  }
  return { events, more: events.length < stored.length };
}
