/**
 * What never leaves the machine. Embedding a region sends its text to a
 * provider, so a file or region that may hold a credential is left out of the
 * index entirely. The rules err toward leaving out: a region wrongly withheld
 * is still found by `search`, and a credential wrongly sent cannot be recalled.
 */

import { isCredentialPath } from '../risk.js';
import { findSecretValues, type SecretScanOptions } from '../secret-values.js';

/** Files that carry credentials under names the path rules do not catch. */
const CREDENTIAL_FILES =
  /(?:^|\/)(?:\.npmrc|\.netrc|\.pypirc|\.pgpass|\.htpasswd|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)[^/]*)$|\.(?:pem|p12|pfx|jks|ppk|kdbx|tfstate|tfvars)$/i;

/**
 * Values that are credentials by shape, wherever they sit. Looser than the scan
 * a diff is held to (`secret-values.ts`), which must not refuse ordinary code,
 * and like it with one place to start in any run of characters a pattern repeats.
 */
const CREDENTIAL_VALUES: readonly RegExp[] = [
  // To its end marker, or to the end of the text: every line between is the key.
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END |$)/,
  /\b(?:sk|pk|rk)-(?:[A-Za-z0-9]+[-_]){0,4}[A-Za-z0-9]{16,}/,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b(?:gh[posru]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|glpat-[A-Za-z0-9_-]{20,})/,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[A-Za-z0-9_-]{30,}/,
  /\.(?<=\bey[A-Za-z0-9_-]{10,}\.)[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  // A literal bound to a secret's name, and a password inside a URL.
  /(?:pass(?:word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["'`]?\s*[:=]\s*["'`][^\s"'`]{8,}["'`]/i,
  /(?<=[a-z0-9+.-]):\/\/[^\s/:@"'`]+:[^\s/@"'`$]{4,}@/i,
  // The same binding unquoted, as config files write it. A digit tells a value from a type or a variable's name.
  /^[^\S\n]*[\w.-]*(?:pass(?:word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[^\S\n]*[:=][^\S\n]*(?=\S*\d)[^\s"'`$<({[]{8,}[^\S\n]*$/im,
];

/** Whether a repo-relative path is withheld whatever its content. */
export function isWithheldPath(path: string): boolean {
  return isCredentialPath(path) || CREDENTIAL_FILES.test(path);
}

/** Whether text holds something shaped like a credential's value. */
export function holdsCredentialValue(text: string): boolean {
  return credentialSpans(text).length > 0;
}

/** The 1-based first and last lines of something shaped like a credential's value. */
export interface CredentialSpan {
  startLine: number;
  endLine: number;
}

/**
 * Where a file holds credential values. Found over the whole file, because a
 * region cut from the middle of a value no longer looks like one.
 */
export function credentialSpans(content: string, options: SecretScanOptions = {}): CredentialSpan[] {
  const lineAt = lineFinder(content);
  const byShape = CREDENTIAL_VALUES.flatMap((shape) =>
    [...content.matchAll(new RegExp(shape.source, `${shape.flags}g`))].map((match) => ({ start: match.index, end: match.index + match[0].length })),
  );
  const scanned = findSecretValues(content, options).filter((match) => match.plausible);
  return [...byShape, ...scanned].map(({ start, end }) => ({ startLine: lineAt(start), endLine: lineAt(end) }));
}

/** What stands in the place of a line that is not shown. */
export const WITHHELD_LINE = '[withheld: this line may hold a credential]';

/** The 1-based numbers of the lines that hold any part of something shaped like a credential. */
export function credentialLines(content: string, options: SecretScanOptions = {}): Set<number> {
  const lines = new Set<number>();
  for (const { startLine, endLine } of credentialSpans(content, options)) {
    for (let line = startLine; line <= endLine; line++) lines.add(line);
  }
  return lines;
}

/** `text` with {@link WITHHELD_LINE} in the place of every run of lines that may hold a credential. */
export function withoutCredentialLines(text: string, options: SecretScanOptions = {}): string {
  const withheld = credentialLines(text, options);
  return text
    .split('\n')
    .flatMap((line, i) => (!withheld.has(i + 1) ? [line] : withheld.has(i) ? [] : [WITHHELD_LINE]))
    .join('\n');
}

/** Gives the 1-based line of a character. The line breaks are found once, however many characters are asked about. */
function lineFinder(content: string): (at: number) => number {
  const breaks: number[] = [];
  for (let at = content.indexOf('\n'); at !== -1; at = content.indexOf('\n', at + 1)) breaks.push(at);
  return (at) => {
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (breaks[middle]! < at) low = middle + 1;
      else high = middle;
    }
    return low + 1;
  };
}
