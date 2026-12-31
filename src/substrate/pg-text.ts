/**
 * Text as Postgres will take it. Much of what the factory stores was written by a
 * model or read from a repo, and such text can hold two things Postgres refuses:
 * a NUL character, as a binary file read as text does, and half of a surrogate
 * pair, as an emoji cut in two does. Each becomes U+FFFD, the replacement
 * character, so that one odd character cannot lose an event or strand a job.
 */

/** For a `text` column. The driver itself replaces half a surrogate pair. */
export function pgText(value: string): string {
  return value.replaceAll('\0', '\ufffd');
}

/** For a `jsonb` column. */
export function pgJson(value: unknown): string {
  // JSON.stringify escapes only the surrogates that have lost their other half.
  // Every escape is matched, so that an escaped backslash before `u0000` is not taken for one of these.
  return JSON.stringify(value).replace(/\\(?:(u0000|ud[89a-f][0-9a-f]{2})|.)/g, (escape, refused) =>
    refused === undefined ? escape : '\ufffd',
  );
}
