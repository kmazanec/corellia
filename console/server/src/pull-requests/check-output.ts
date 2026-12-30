/**
 * What a failed check said, as short as it can be and still be acted on: its own
 * summary, the lines it pointed at, and the end of its log. Credentials that CI
 * printed are masked before anything is cut, while they can still be recognised.
 */

import { maskSecretValues } from '../factory.js';
import type { RawCheckRun } from './checks.js';
import { readLogTail } from './log-tail.js';
import type { RepoReads } from './repo-reads.js';

const SUMMARY_CHARS = 1_000;
const ANNOTATIONS_CHARS = 1_000;
const LOG_CHARS = 5_500;
const ANNOTATIONS_READ = 50;
/** Finished runs whose output is kept: a pull request that stays red is looked at many times. */
const REMEMBERED = 200;

interface RawAnnotation {
  path: string;
  start_line: number;
  annotation_level: string | null;
  title: string | null;
  message: string | null;
}

export class CheckOutputs {
  /** By the run's id. A finished run says the same thing for good. */
  readonly #known = new Map<number, string>();

  async of(reads: RepoReads, run: RawCheckRun): Promise<string> {
    const known = this.#known.get(run.id);
    if (known !== undefined) return known;
    const [annotations, log] = await Promise.all([readAnnotations(reads, run), readLog(reads, run)]);
    const output = [summaryOf(run), annotations, log ?? ''].filter((part) => part !== '').join('\n\n');
    if (log !== null) this.#remember(run.id, output);
    return output;
  }

  #remember(id: number, output: string): void {
    this.#known.set(id, output);
    const oldest = this.#known.keys().next().value;
    if (this.#known.size > REMEMBERED && oldest !== undefined) this.#known.delete(oldest);
  }
}

function summaryOf({ output: { title, summary, text } }: RawCheckRun): string {
  const said = [title, summary, text].map((part) => part?.trim() ?? '').filter((part) => part !== '');
  return beginningOf(maskSecretValues(said.join('\n')), SUMMARY_CHARS);
}

/** Where in the code the check found fault. Notices are remarks, not faults. */
async function readAnnotations(reads: RepoReads, { id, output }: RawCheckRun): Promise<string> {
  if (output.annotations_count === 0) return '';
  const all = await reads.one<RawAnnotation[]>('checks', `/check-runs/${id}/annotations?per_page=${ANNOTATIONS_READ}`, 'list annotations');
  const lines = (all ?? [])
    .filter((a) => a.annotation_level !== 'notice')
    .map(({ path, start_line, title, message }) => `${path}:${start_line}: ${[title, message].filter((part) => part).join(': ')}`);
  return beginningOf(maskSecretValues(lines.join('\n')), ANNOTATIONS_CHARS);
}

/** The end of a GitHub Actions job's log: empty when there is none, null when it could not be had this time. */
async function readLog(reads: RepoReads, { id, app }: RawCheckRun): Promise<string | null> {
  if (app?.slug !== 'github-actions') return '';
  try {
    // A job of GitHub Actions and its check run have the same id.
    const response = await reads.jobLog(id);
    const tail = response === null ? null : await readLogTail(response);
    return tail === null ? '' : endOf(maskSecretValues(tail), LOG_CHARS);
  } catch {
    return null;
  }
}

/** As many whole lines from the start of `text` as fit. */
function beginningOf(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const cut = text.lastIndexOf('\n', chars);
  return `${text.slice(0, cut > 0 ? cut : chars)}\n…`;
}

/** As many whole lines from the end of `text` as fit. */
function endOf(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const cut = text.indexOf('\n', text.length - chars);
  return `…\n${text.slice(cut === -1 ? text.length - chars : cut + 1)}`;
}
