/**
 * Prove a deploy script's safety from its text. The factory never runs a deploy
 * script, not even to see it refuse: a script that is wrong about its guard is
 * exactly the one that would deploy. So the guard must have one recognisable
 * form, and everything ahead of it must be something that plainly does nothing.
 */

import { CONFIRM_FLAG } from './spec.js';

interface Line {
  text: string;
  number: number;
}

/** The guard every deploy script opens with, after `set -euo pipefail`. */
export const GUARD_FORM = [
  'set -euo pipefail',
  '',
  `if [[ "\${1:-}" != "${CONFIRM_FLAG}" ]]; then`,
  `  echo "Refusing to deploy without ${CONFIRM_FLAG}." >&2`,
  '  exit 64',
  'fi',
].join('\n');

const SET_OPTIONS = /^set(?:\s+(?:-[A-Za-z]+|pipefail))+$/;
const STOPS_ON_ERROR = /^set\s+(?:.*\s)?-[A-Za-z]*e/;
const GUARD = new RegExp(`^if \\[\\[? "\\$\\{1:-\\}" != "?${CONFIRM_FLAG}"? \\]\\]?; then$`);
/** An unescaped backslash as the line's very last character; one before a trailing space continues nothing. */
const CONTINUES = /(?<!\\)(?:\\\\)*\\$/;
const NONZERO_EXIT = /\bexit\s+[1-9]\d*\b/;

/**
 * Null when nothing in the script can run without the confirmation argument;
 * otherwise what breaks that.
 */
export function guardProblem(script: string): string | null {
  const lines = statements(script);
  let i = 0;
  let stopsOnError = false;
  while (i < lines.length && SET_OPTIONS.test(lines[i]!.text)) {
    stopsOnError ||= STOPS_ON_ERROR.test(lines[i]!.text);
    i++;
  }
  if (!stopsOnError) return `the script must start with "set -euo pipefail", so a failed step stops it`;

  const guard = lines[i];
  if (guard === undefined || !GUARD.test(guard.text)) {
    return `line ${guard?.number ?? 1}: the first statement must be the confirmation guard:\n${GUARD_FORM}`;
  }
  for (i++; i < lines.length; i++) {
    const { text, number } = lines[i]!;
    if (/^exit [1-9]\d*$/.test(text)) {
      return lines[i + 1]?.text === 'fi'
        ? null
        : `line ${number}: the guard must close with "fi" straight after its exit`;
    }
    if (!onlyPrints(text)) {
      return `line ${number}: the guard may only print a message and then exit with a non-zero status`;
    }
  }
  return 'the guard never exits';
}

/**
 * Null when the script deploys, then ends on a health check of `healthPath` that
 * fails the script when the app is down and prints how to roll back; otherwise
 * what is missing.
 */
export function healthCheckProblem(script: string, healthPath: string): string | null {
  const lines = statements(script);
  const holders = healthUrlVariables(lines, healthPath);
  const checks = lines.flatMap((line, i) => (checksHealth(line.text, healthPath, holders) ? [i] : []));
  const last = checks[checks.length - 1];
  if (last === undefined) {
    return `no health check: end with "curl --fail" against a URL containing ${healthPath}`;
  }

  const guardEnd = lines.findIndex((line) => line.text === 'fi');
  const deploys = ({ text }: Line): boolean => !isInert(text) && !/^for\s/.test(text);
  if (!lines.slice(guardEnd + 1, last).some(deploys)) {
    return 'nothing is deployed between the confirmation guard and the health check';
  }

  const check = lines[last]!;
  const tail = lines.slice(last + 1);
  const later = tail.find((line) => !isInert(line.text));
  if (later !== undefined) {
    return `line ${later.number}: the health check must come last, but this runs after it`;
  }
  const failsAlone = /^curl\s/.test(check.text) && !check.text.includes('||') && !/&\s*$/.test(check.text);
  if (!failsAlone && ![check, ...tail].some((line) => NONZERO_EXIT.test(line.text))) {
    return `line ${check.number}: a failed health check must end the script with a non-zero exit`;
  }
  if (![check, ...tail].some((line) => /\b(?:echo|printf)\b.*\broll(?:ing)?[ -]?back\b/i.test(line.text))) {
    return `line ${check.number}: a failed health check must print how to roll back`;
  }
  return null;
}

/** Statements with their line numbers: continuations joined, blanks and comment lines dropped. */
function statements(script: string): Line[] {
  const out: Line[] = [];
  let pending: Line | null = null;
  script.split('\n').forEach((raw, i) => {
    const joined: Line = pending === null
      ? { text: raw.trim(), number: i + 1 }
      : { text: `${pending.text} ${raw.trim()}`, number: pending.number };
    pending = null;
    if (joined.text === '' || joined.text.startsWith('#')) return;
    if (CONTINUES.test(raw)) pending = { ...joined, text: joined.text.slice(0, -1).trim() };
    else out.push(joined);
  });
  return pending === null ? out : [...out, pending];
}

/** An echo or printf that runs nothing else: no substitution, chaining, or redirect but stderr. */
function onlyPrints(text: string): boolean {
  if (!/^(?:echo|printf)\b/.test(text) || /\$['"]/.test(text)) return false;
  // One left-to-right pass, so a quote character inside the other kind of quotes
  // never hides live text. A string holding a substitution matches neither form,
  // and its leftover quote fails the test below.
  const unquoted = text.replace(/'[^']*'|"(?:[^"\\$`]|\\.|\$(?!\())*"|\\./g, '');
  return !/[`;&|<>()"']/.test(unquoted.replace(/>&2/g, ''));
}

/** Statements that change nothing outside the script: printing, waiting, control flow, plain assignment. */
function isInert(text: string): boolean {
  return (
    onlyPrints(text) ||
    /^(?:then|else|fi|do|done|break|continue|\}|;;|esac)$/.test(text) ||
    /^exit(?:\s+\d+)?$/.test(text) ||
    /^sleep\s+[\w."${}]+$/.test(text) ||
    /^:\s+"\$\{\w+:\?[^"`(]*\}"$/.test(text) ||
    /^(?:(?:local|readonly|export)\s+)?[A-Za-z_]\w*=(?:[^`(;&|\s"']|"[^"`]*"|'[^']*')*$/.test(text) &&
      !text.includes('$(')
  );
}

function healthUrlVariables(lines: Line[], healthPath: string): string[] {
  return lines.flatMap(({ text }) => {
    const assignment = /^(?:(?:local|readonly|export)\s+)?([A-Za-z_]\w*)=(.*)$/.exec(text);
    return assignment !== null && assignment[2]!.includes(healthPath) ? [assignment[1]!] : [];
  });
}

function checksHealth(text: string, healthPath: string, urlVariables: string[]): boolean {
  if (!/(?:^|[\s!(])curl\s/.test(text) || onlyPrints(text)) return false;
  if (!/\s(?:--fail(?:-with-body)?|-(?!-)[A-Za-z]*f[A-Za-z]*)(?=\s)/.test(text)) return false;
  return text.includes(healthPath) || urlVariables.some((v) => new RegExp(`\\$\\{?${v}\\b`).test(text));
}
