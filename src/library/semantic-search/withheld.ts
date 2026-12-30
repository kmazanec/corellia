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
  const byShape = CREDENTIAL_VALUES.flatMap((shape) =>
    [...content.matchAll(new RegExp(shape.source, `${shape.flags}g`))].map((match) => {
      const startLine = lineBreaksIn(content.slice(0, match.index)) + 1;
      return { startLine, endLine: startLine + lineBreaksIn(match[0]) };
    }),
  );
  const scanned = findSecretValues(content, options)
    .filter((match) => match.plausible)
    .map((match) => ({ startLine: match.line, endLine: match.line + lineBreaksIn(content.slice(match.start, match.end)) }));
  return [...byShape, ...scanned];
}

function lineBreaksIn(text: string): number {
  return text.split('\n').length - 1;
}
