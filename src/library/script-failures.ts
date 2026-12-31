/**
 * Reads which failures a script's output reports, so two runs of the same script
 * can be compared by what failed and not only by exit code.
 *
 * Three kinds of evidence count: failures the runner names, the totals it prints,
 * and any other line that states an error. A run has nothing new only when every
 * one of them occurred at least as often in the earlier run. That errs towards
 * calling a failure new, because the caller excuses the ones that are not.
 */

import type { ScriptResult } from '../contract/tool.js';

export type FailureComparison =
  /** Every failure was there before. `failures` names them. */
  | { kind: 'same'; failures: string[] }
  | { kind: 'new'; failures: string[] }
  /** The two runs cannot be compared, for the stated reason. */
  | { kind: 'incomparable'; reason: string };

interface FailureEvidence {
  /** Failures the runner names, in order. */
  named: string[];
  /** Every piece of evidence, with how often it occurred. */
  counts: Map<string, number>;
}

/** Compare two failed runs of one script. */
export function compareFailures(before: ScriptResult, after: ScriptResult): FailureComparison {
  for (const [when, run] of [['earlier', before], ['later', after]] as const) {
    if (run.timedOut) return { kind: 'incomparable', reason: `the ${when} run timed out` };
    if (run.exitStatus === null || run.outputTruncated === true) {
      return { kind: 'incomparable', reason: `the ${when} run was cut short` };
    }
  }
  if (before.exitStatus !== after.exitStatus) {
    return { kind: 'incomparable', reason: `it exited ${before.exitStatus} before and ${after.exitStatus} now` };
  }
  const earlier = readFailures(before.fullOutput);
  const later = readFailures(after.fullOutput);
  if (earlier.named.length === 0 || later.named.length === 0) {
    return { kind: 'incomparable', reason: 'its output names no failure to compare' };
  }
  const added = [...later.counts].filter(([evidence, count]) => count > (earlier.counts.get(evidence) ?? 0));
  if (added.length === 0) return { kind: 'same', failures: distinct(later.named) };
  const addedNames = distinct(later.named.filter((name) => added.some(([evidence]) => evidence === name)));
  if (addedNames.length > 0) return { kind: 'new', failures: addedNames };
  return {
    kind: 'new',
    failures: added.map(([evidence, count]) => `${evidence} (${count}, was ${earlier.counts.get(evidence) ?? 0})`),
  };
}

/** How the runners we can read name one failure. A `file` group is made part of the name. */
const NAMED_FAILURES: readonly RegExp[] = [
  /^\s*FAIL\s+(?<name>\S.*)$/, // vitest, jest, go test's package line
  /^\s*[×✕✗]\s+(?<name>\S.*)$/, // vitest, jest
  /^\s*✖\s+(?!\d+ problems?\b|failing tests:$)(?<name>\S.*)$/, // node --test, but not a heading or eslint's total
  /^\s*●\s+(?<name>\S.*›.*|Test suite failed to run)$/, // jest
  /^\s*not ok\s+\d+\s*(?:-\s*)?(?<name>\S.*)$/, // TAP
  /^(?<file>[^\s(][^(]*)\(\d+,\d+\):\s+error\s+(?<name>TS\d+:.+)$/, // tsc
  /^(?<file>\S+?):\d+:\d+\s+-\s+error\s+(?<name>TS\d+:.+)$/, // tsc --pretty
  /^(?<file>\S+?):\d+(?::\d+)?:\s+(?:fatal )?error:\s+(?<name>.+)$/, // gcc, clang, mypy
  /^(?:FAILED|ERROR)\s+(?<name>\S+::\S+|\S+\.py\b)/, // pytest
  /^\s*--- FAIL:\s+(?<name>\S+)/, // go test
  /^test\s+(?<name>\S+)\s+\.\.\.\s+FAILED$/, // cargo test
];

/** eslint prints a file once, then its problems indented below it. */
const PROBLEM_UNDER_FILE = /^\s+\d+:\d+\s+error\s+(?<name>\S.*)$/;
const FILE_HEADING = /^\S*[/\\.]\S*$/;

const TOTAL = /(?<!\d)(\d+)\s+(?:tests?\s+)?(?:failed|failing|failures?|errors?)\b/gi;
const TAP_TOTAL = /^\s*[#ℹ]\s*(fail|cancelled)\s+(\d+)\s*$/;
const ERROR_STATEMENT = /^\s*(?:[\w.]*(?:Error|Exception)\b|error\b|fatal\b|panic\b)/i;

function readFailures(output: string): FailureEvidence {
  const named: string[] = [];
  const counts = new Map<string, number>();
  const count = (evidence: string, times = 1): void => {
    counts.set(evidence, (counts.get(evidence) ?? 0) + times);
  };
  let file = '';
  for (const line of withoutColor(output).split('\n')) {
    if (FILE_HEADING.test(line)) file = line;
    const name = failureNamed(line, file);
    if (name !== null) {
      named.push(name);
      count(name);
      continue;
    }
    const totals = totalsIn(line);
    for (const [label, times] of totals) count(label, times);
    if (totals.length === 0 && ERROR_STATEMENT.test(line)) count(withoutVariableParts(line));
  }
  return { named, counts };
}

function failureNamed(line: string, fileHeading: string): string | null {
  for (const pattern of NAMED_FAILURES) {
    const groups = pattern.exec(line)?.groups;
    if (groups?.['name'] !== undefined) return failureName(groups['file'], groups['name']);
  }
  const problem = PROBLEM_UNDER_FILE.exec(line)?.groups?.['name'];
  return problem === undefined ? null : failureName(fileHeading, problem);
}

function failureName(file: string | undefined, name: string): string {
  const text = name.trimEnd().replace(/(?:(?<!\s)\s+\(?|\(|(?<!\d))\d+(?:\.\d+)?\s?m?s\)?$/, '').replace(/\s+/g, ' ').trim();
  return file === undefined || file === '' ? text : `${file}: ${text}`;
}

/** Each total on the line, keyed by the words before it in the singular, so that it compares with itself. */
function totalsIn(line: string): [label: string, times: number][] {
  const tap = TAP_TOTAL.exec(line);
  if (tap !== null) return [[`total ${tap[1]}`, Number(tap[2])]];
  return [...line.matchAll(TOTAL)].map((match) => [
    `total ${line.slice(0, match.index).replace(/[^A-Za-z]+/g, ' ').replace(/s\b/g, '').trim()}`.trim(),
    Number(match[1]),
  ]);
}

function withoutColor(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

/** Drops what changes from run to run: temporary paths, hashes, and numbers. */
function withoutVariableParts(line: string): string {
  return line
    .replace(/\/(?:tmp|var\/folders)\/\S+/g, '<temporary path>')
    .replace(/\b(?=\w*\d)[0-9a-f]{6,}\b/gi, '#')
    .replace(/\d+/g, '#')
    .trim();
}

/** Without repeats, and without a short form of a name that is also given in full. */
function distinct(names: string[]): string[] {
  return [...new Set(names)].filter((name, _index, all) => !all.some((other) => other !== name && other.endsWith(name)));
}
