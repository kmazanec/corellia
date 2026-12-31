/**
 * The fetch a brain on borrowed keys makes its provider calls through (ADR-053).
 *
 * It does two things a plain fetch does not. No key it was given survives in an
 * error it returns or throws, because those texts travel on into transcripts and
 * events. And when a provider turns down the key itself, it says so once and then
 * answers every later call on that key the same way without sending it: nothing
 * in the run can fix a refused key, so the run winds down instead of retrying.
 */

/** What a provider held against a key. */
export type KeyFault = 'invalid' | 'out-of-credit' | 'forbidden';

export interface KeyedFetchOptions {
  /** The keys in use, by env name. */
  keys: Readonly<Record<string, string>>;
  /** Told once per key when its provider refuses it. Absent: refusals pass through as any other error. */
  onKeyRefused?: (keyName: string, fault: KeyFault) => void;
  fetchImpl?: typeof fetch;
}

/** The key fault a provider's error answer describes, or null when the fault lies elsewhere. */
export function keyFault(status: number, body: string): KeyFault | null {
  if (status === 401) return 'invalid';
  if (status === 402) return 'out-of-credit';
  // Anthropic reports an empty balance as an invalid request.
  if (status === 400 && /credit balance/i.test(body)) return 'out-of-credit';
  // A moderated prompt also answers 403, and says nothing about the key.
  if (status === 403 && !/moderation|flagged/i.test(body)) return /credit|limit/i.test(body) ? 'out-of-credit' : 'forbidden';
  return null;
}

export function keyedFetch(opts: KeyedFetchOptions): typeof fetch {
  const refused = new Map<string, () => Response>();
  const redact = (text: string) => Object.values(opts.keys).reduce((out, key) => out.replaceAll(key, '[redacted key]'), text);

  return async (input, init) => {
    const keyName = keyInUse(opts.keys, init?.headers);
    const known = keyName === undefined ? undefined : refused.get(keyName);
    if (known) return known();

    const response = await (opts.fetchImpl ?? fetch)(input, init).catch((err: unknown) => {
      throw withoutKeys(err, redact);
    });
    if (response.ok) return response;

    const body = redact(await response.text());
    const answer = () => new Response(body || null, { status: response.status, statusText: response.statusText });
    const fault = keyFault(response.status, body);
    if (keyName !== undefined && fault !== null && opts.onKeyRefused) {
      refused.set(keyName, answer);
      opts.onKeyRefused(keyName, fault);
    }
    return answer();
  };
}

/** Which of the keys a request carries, if any: a keyless local model carries none. */
function keyInUse(keys: Readonly<Record<string, string>>, headers: RequestInit['headers']): string | undefined {
  const sent: string[] = headers instanceof Headers ? [...headers.values()] : Object.values(headers ?? {}).flat();
  return Object.keys(keys).find((name) => sent.some((value) => value.includes(keys[name]!)));
}

/** The same error, or a copy of it with the keys taken out of its message. */
function withoutKeys(err: unknown, redact: (text: string) => string): unknown {
  if (!(err instanceof Error) || redact(err.message) === err.message) return err;
  const clean = new Error(redact(err.message));
  clean.name = err.name;
  return clean;
}
