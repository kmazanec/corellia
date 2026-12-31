/** The lines a job changed, as the engine recorded them when the job's run ended. */

import type { FactoryEvent } from '../../factory.js';
import { capText } from './capped.js';
import { diffOf, type FileDiffPayload } from './payloads.js';

/** The most of one file's diff that is sent. The engine records less than this. */
const MAX_DIFF_BYTES = 256 * 1024;

/** What there is to read of a file's change: all of it, the start of it, or the reason there is nothing. */
export type DiffState = 'whole' | 'cut' | NonNullable<FileDiffPayload['omitted']>;

export interface FileDiffText {
  /** The hunks of a unified diff, without file headers. */
  patch: string;
  /** `patch` stops before the end of the change. */
  cut: boolean;
}

export interface RecordedDiffs {
  files: FileDiffPayload[];
  /** How many files changed, when more did than are listed. */
  total: number;
}

/** The newest diff in the log, or null when none was recorded. */
export function recordedDiffs(events: readonly FactoryEvent[]): RecordedDiffs | null {
  const recorded = events.filter((e) => e.type === 'diff-recorded').at(-1);
  return recorded === undefined ? null : { files: diffOf(recorded), total: recorded.diff.total };
}

export function diffState(file: FileDiffPayload): DiffState {
  if (file.patch === undefined) return file.omitted ?? 'unreadable';
  return file.cut || Buffer.byteLength(file.patch) > MAX_DIFF_BYTES ? 'cut' : 'whole';
}

/** One changed file's diff, or null when there is none to read. */
export function fileDiff(events: readonly FactoryEvent[], path: string): FileDiffText | null {
  const file = recordedDiffs(events)?.files.find((f) => f.path === path);
  if (file?.patch === undefined) return null;
  return { patch: capText(file.patch, MAX_DIFF_BYTES).text, cut: diffState(file) === 'cut' };
}
