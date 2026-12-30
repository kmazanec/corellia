/**
 * The factory's one secret-value scanner. It tells a credential's VALUE (a token,
 * a key block, `password = <value>`) from a REFERENCE to where one lives (an
 * env-var name, a vault path, a template slot). Code, docs, and knowledge
 * artifacts may carry references only.
 *
 * Two detectors:
 *   - token shapes: provider-prefixed keys, JWTs, private-key blocks. The shape
 *     alone identifies them, wherever they sit.
 *   - named values: a value bound to a name whose last word is a secret noun
 *     (`apiKey`, `DB_PASSWORD`), a password inside a URL, or a bearer header.
 *     The name supplies the meaning, so the value must also look generated.
 *
 * There is no bare-entropy detector. Integrity hashes, git SHAs, UUIDs, and
 * base64 images are as random as a key, so randomness alone says nothing.
 *
 * A match never carries the value. Callers put matches in refusals, events, and
 * transcripts, and all three are kept.
 *
 * The text can be one line of a megabyte, written to be slow to read. Each pattern
 * therefore has one place to start in a run of characters it repeats, so the time
 * a scan takes grows with the text and no line is too long to look at.
 */

import { wordsOf } from './words.js';

export interface SecretValueMatch {
  /** What was found, for a message: `AWS access key id`, `secret assignment`. */
  kind: string;
  /** 1-based line within the scanned text. */
  line: number;
  /** Character span of the value within the scanned text. */
  start: number;
  end: number;
  /**
   * Whether the value could be a live credential. False for a placeholder, a
   * recognisably fake token, or an ordinary word in a value position.
   */
  plausible: boolean;
}

export interface SecretScanOptions {
  /**
   * Whether an unquoted right-hand side is a value (`.env`, YAML, prose) or an
   * expression (program source, where `token: goalToken` names a variable).
   */
  unquotedValues?: boolean;
  /**
   * Whether the text is test code, where short invented passwords and UUIDs are
   * data. Token shapes are held to the same bar everywhere.
   */
  testCode?: boolean;
}

const TOKEN_SHAPES: readonly { kind: string; re: RegExp }[] = [
  { kind: 'provider-prefixed key', re: /\b(?:sk|pk|rk)-(?:[A-Za-z0-9]+[-_]){0,4}[A-Za-z0-9]{16,}[A-Za-z0-9_-]*/g },
  { kind: 'Stripe live key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g },
  { kind: 'AWS access key id', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { kind: 'GitHub token', re: /\b(?:gh[posru]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { kind: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { kind: 'Slack token', re: /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g },
  { kind: 'Slack webhook', re: /\bhooks\.slack\.com\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/[A-Za-z0-9]{20,}/g },
  { kind: 'Google API key', re: /\bAIza[A-Za-z0-9_-]{30,}/g },
  { kind: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
];

/** Found from the first dot, whose left side is read back to where the header begins. */
const JWT = /\.(?<=\b(ey[A-Za-z0-9_-]{10,})\.)([A-Za-z0-9_-]{10,})\.([A-Za-z0-9_-]{10,})/g;
/** Claims only a sample token carries. */
const FAKE_CLAIMS = /@?example\.(?:com|org|net)|\bfake|\bdummy|john doe/i;
const PRIVATE_KEY_HEADER = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/g;
const URL_PASSWORD = /(?<=[a-z0-9+.-]):\/\/[^\s/:@"'`]{1,64}:([^\s/@"'`]{8,})@/gi;
const BEARER = /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g;

/** `name = "value"`, `"name": "value"`, `name: string = 'value'`, `NAME=value`. */
const ASSIGNMENT =
  /(?<![\w$.-])[\d.-]*([A-Za-z_$][\w$.-]*)["'`]?\s*(?::\s*[A-Za-z_][\w.<>[\]| ]{0,40}?(?==))?(?:={1,3}|:=|=>|:)\s*(?:(["'`])([^"'`\n]*)\2|([^\s"'`,;)}\]]+))/g;
const MAY_NAME_A_SECRET = /pass|pwd|secret|token|key|credential/i;

/** Encoded content that is random by nature and never a credential. */
const OPAQUE_BLOB = /\bsha(?:1|256|384|512)-[A-Za-z0-9+/]+={0,2}|\bdata:[\w/+.;=-]*;base64,[A-Za-z0-9+/=]+/g;

const MIN_NAMED_VALUE_LENGTH = 8;
const MIN_NAMED_VALUE_LENGTH_IN_TESTS = 20;

/** Every secret-shaped value in `text`, plausible or not, in text order. */
export function findSecretValues(text: string, options: SecretScanOptions = {}): SecretValueMatch[] {
  const scanned = text.replace(OPAQUE_BLOB, (blob) => ' '.repeat(blob.length));
  const matches = [
    ...tokenShapeMatches(scanned),
    ...jwtMatches(scanned),
    ...privateKeyMatches(scanned),
    ...namedValueMatches(scanned, options),
  ].sort((a, b) => a.start - b.start || b.end - a.end);

  // `apiKey = "sk-..."` is found by both detectors; the token shape says more.
  // In text order, only the last match kept can reach into the next one.
  const distinct: RawMatch[] = [];
  for (const match of matches) {
    const last = distinct.at(-1);
    if (last === undefined || match.start >= last.end) distinct.push(match);
    else if (match.plausible && !last.plausible) distinct[distinct.length - 1] = match;
  }
  return withLines(text, distinct);
}

/** `text` with every plausible secret value replaced by a note of its kind. */
export function maskSecretValues(text: string, options: SecretScanOptions = {}): string {
  let masked = '';
  let copiedTo = 0;
  for (const match of findSecretValues(text, options)) {
    if (!match.plausible) continue;
    masked += `${text.slice(copiedTo, match.start)}[${match.kind} withheld]`;
    copiedTo = match.end;
  }
  return masked + text.slice(copiedTo);
}

type RawMatch = Omit<SecretValueMatch, 'line'>;

function tokenShapeMatches(text: string): RawMatch[] {
  return TOKEN_SHAPES.flatMap(({ kind, re }) =>
    [...text.matchAll(re)].map((m) => ({
      kind,
      start: m.index,
      end: m.index + m[0].length,
      plausible: /\d/.test(m[0]) && !isObviouslyFake(m[0]),
    })),
  );
}

function jwtMatches(text: string): RawMatch[] {
  return [...text.matchAll(JWT)].map((m) => ({
    kind: 'JWT',
    start: m.index - m[1]!.length,
    end: m.index + m[0].length,
    plausible: !isObviouslyFake(m[3]!) && !FAKE_CLAIMS.test(Buffer.from(m[2]!, 'base64url').toString('utf-8')),
  }));
}

/** A header with no key body after it is a mention of the format, not a key. */
function privateKeyMatches(text: string): RawMatch[] {
  const headers = [...text.matchAll(PRIVATE_KEY_HEADER)];
  return headers.map((m, i) => {
    const bodyStart = m.index + m[0].length;
    const upToNext = text.slice(bodyStart, headers[i + 1]?.index);
    const footer = upToNext.indexOf('-----END');
    const end = footer === -1 ? bodyStart : bodyStart + footer;
    const body = upToNext
      .slice(0, footer === -1 ? 400 : footer)
      .replace(/\\[rn]|["'`+,\s]/g, '');
    const key = /[A-Za-z0-9+/=]{40,}/.exec(body)?.[0].slice(0, 64);
    return { kind: 'PEM private key', start: m.index, end, plausible: key !== undefined && !isObviouslyFake(key) };
  });
}

function namedValueMatches(text: string, options: SecretScanOptions): RawMatch[] {
  const named: { kind: string; start: number; value: string }[] = [];

  for (const m of text.matchAll(URL_PASSWORD)) {
    const value = m[1]!;
    named.push({ kind: 'password in a URL', start: m.index + m[0].length - 1 - value.length, value });
  }
  for (const m of text.matchAll(BEARER)) {
    const value = m[1]!;
    named.push({ kind: 'bearer token', start: m.index + m[0].length - value.length, value });
  }
  if (MAY_NAME_A_SECRET.test(text)) {
    for (const m of text.matchAll(ASSIGNMENT)) {
      if (!namesASecret(m[1]!)) continue;
      const quoted = m[3];
      if (quoted === undefined && options.unquotedValues === false) continue;
      const value = quoted ?? m[4]!;
      const closingQuote = quoted === undefined ? 0 : 1;
      named.push({
        kind: 'secret assignment',
        start: m.index + m[0].length - closingQuote - value.length,
        value,
      });
    }
  }

  return named
    .filter(({ value }) => value.length >= MIN_NAMED_VALUE_LENGTH && !/\s/.test(value) && !isReference(value))
    .map(({ kind, start, value }) => ({
      kind,
      start,
      end: start + value.length,
      plausible: looksGenerated(value) && !isObviouslyFake(value) && !(options.testCode === true && isTestData(value)),
    }));
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const SECRET_NOUNS = new Set([
  'password', 'passwd', 'passphrase', 'pwd', 'pass', 'secret', 'token', 'credential', 'credentials', 'apikey',
]);
const SECRET_KEY_QUALIFIERS = new Set([
  'api', 'access', 'private', 'secret', 'signing', 'encryption', 'auth', 'account', 'master',
]);
/** Trailing words that qualify a secret without changing what it holds. */
const NEUTRAL_SUFFIXES = new Set(['prod', 'production', 'staging', 'dev', 'live', 'base', 'value', 'default']);

/**
 * Whether a name's last word is a secret noun. `dbPassword` holds a password;
 * `passwordField`, `tokenType`, and `tokenizer` hold something about one.
 */
function namesASecret(name: string): boolean {
  const words = wordsOf(name);
  while (words.length > 1 && (/^\d+$/.test(words.at(-1)!) || NEUTRAL_SUFFIXES.has(words.at(-1)!))) words.pop();
  const last = words.at(-1);
  if (last === undefined) return false;
  if (SECRET_NOUNS.has(last)) return true;
  return last === 'key' && SECRET_KEY_QUALIFIERS.has(words.at(-2) ?? '');
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

const ENV_VAR_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const REFERENCE_PREFIX =
  /^(?:[$%<!@&*(]|\{\{|process\.env|os\.environ|os\.getenv|import\.meta|env[.:[(]|ENV\[|System\.getenv|secrets?[.:]|vault:|op:\/\/|arn:|ssm:|file:|[a-z][a-z0-9+.-]*:\/\/)/i;

/** Whether a value names where a secret lives, or how to compute it. */
function isReference(value: string): boolean {
  if (ENV_VAR_NAME.test(value) || REFERENCE_PREFIX.test(value)) return true;
  if (/\$\{|\{\{|\$\(|\.\.\.|…/.test(value)) return true;
  return value.includes('/') && value.split('/').every((segment) => segment === '' || isWordy(segment.replace(/[#:]/g, '-')));
}

/** Words joined by separators or camelCase, each with at most a short number. */
function isWordy(value: string): boolean {
  return /^[-_.?+]*[A-Za-z]{1,40}\d{0,3}(?:[-_.:]+(?:[A-Za-z]{1,40}\d{0,3}|\d{1,4}))*[-_.?!]*$/.test(value);
}

/** Whether a value could have come from a key generator or a human's password. */
function looksGenerated(value: string): boolean {
  if (isWordy(value)) return false;
  if (!/[A-Za-z]/.test(value) || !/[^A-Za-z]/.test(value)) return false;
  // Patterns, calls, colours, and version ranges sit in value positions too.
  if (/[()[\]{}|\\]/.test(value) || /^#[0-9a-f]{3,8}$/i.test(value)) return false;
  if (/^[\^~><=v]*\d+(?:\.[\dx*]+)+(?:[-+][\w.-]+)?$/i.test(value)) return false;
  return new Set(value).size >= 6;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isTestData(value: string): boolean {
  return value.length < MIN_NAMED_VALUE_LENGTH_IN_TESTS || UUID.test(value);
}

const FAKE_MARKER =
  /example|sample|fake|dummy|placeholder|change[-_]?me|replace[-_]?me|redacted|not[-_]?(?:a[-_]?)?real|mock|stub|your[-_]|x{4}|test|demo|foobar|lorem|invalid|secret|password|token|john doe/i;

/** A value that announces itself as made up, or that no generator would produce. */
function isObviouslyFake(value: string): boolean {
  if (FAKE_MARKER.test(value)) return true;
  if (/^(.{1,8})\1+$/.test(value)) return true;
  if (new Set(value).size <= 4) return true;
  return sequentialShare(value) >= 0.5;
}

/** The share of neighbouring characters that repeat or step by one: `aaaa`, `1234`. */
function sequentialShare(value: string): number {
  if (value.length < 2) return 0;
  let steps = 0;
  for (let i = 1; i < value.length; i++) {
    if (Math.abs(value.charCodeAt(i) - value.charCodeAt(i - 1)) <= 1) steps++;
  }
  return steps / (value.length - 1);
}

/** Each match with the line it starts on, counted in one pass over the text. */
function withLines(text: string, matches: readonly RawMatch[]): SecretValueMatch[] {
  let line = 1;
  let newline = text.indexOf('\n');
  return matches.map((match) => {
    for (; newline !== -1 && newline < match.start; newline = text.indexOf('\n', newline + 1)) line++;
    return { ...match, line };
  });
}
