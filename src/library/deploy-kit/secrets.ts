/**
 * Find secret values in a deploy kit. A kit names the secrets a deploy needs;
 * the values live with the provider or in the operator's shell. Findings carry
 * a location and a kind, never the matched text: they are written to the event
 * log, and quoting the secret there would leak it a second time.
 */

import { scanForSecretValue } from '../knowledge-checks.js';

const SECRET_NAME = /secret|token|passw(?:or)?d|passphrase|credential|private_?key|api_?key|access_?key|_key$/i;
/** Names that point at a secret rather than hold one, e.g. a Kubernetes `secretName`. */
const POINTER_NAME = /(?:name|ref|id|path|file|url)$/i;

const URL_PASSWORD = /(?<=[a-z0-9+.-]):\/\/[^\s/:@"']*:([^\s@"'/]+)@/gi;
const VALUE = `(?:"([^"]*)"|'([^']*)'|([^\\s"'\`;|&,)}]+))`;
/** `NAME=value`. Only `=`: in a checklist, "API token: create one…" is prose. */
const ASSIGNMENT = new RegExp(`(?<![\\w$])([A-Za-z_][\\w-]{0,127})\\s*=(?!=)\\s*${VALUE}`, 'g');
const SECRET_FLAG = new RegExp(`--?(password|passwd|token|secret|api-?key|access-token|secret-key)\\s+${VALUE}`, 'g');

/** Locations of secret values in a kit file, whatever its format, as `line <n>: <what>`. */
export function secretsInText(text: string): string[] {
  return atLines(text, secretShape);
}

/** {@link secretsInText}, plus literals given to a secret-named variable or flag. */
export function secretsInScript(text: string): string[] {
  return atLines(text, (line) => secretShape(line) ?? namedLiteral(line));
}

function atLines(text: string, find: (line: string) => string | null): string[] {
  return text.split('\n').flatMap((line, i) => {
    const what = find(line);
    return what === null ? [] : [`line ${i + 1}: ${what}`];
  });
}

/** A value that is a secret by its own shape: a provider key, a JWT, a password in a URL. */
function secretShape(line: string): string | null {
  for (const match of line.matchAll(URL_PASSWORD)) {
    if (!isReference(match[1]!)) return 'password in a URL';
  }
  const kind = scanForSecretValue(line);
  // That pattern matches prose; a named literal is judged more precisely here.
  return kind === 'secret assignment' ? null : kind;
}

function namedLiteral(line: string): string | null {
  for (const pattern of [ASSIGNMENT, SECRET_FLAG]) {
    for (const match of line.matchAll(pattern)) {
      const name = match[1]!;
      if (holdsSecret(name) && !isReference(match[2] ?? match[3] ?? match[4] ?? '')) {
        return `literal value for ${name}`;
      }
    }
  }
  return null;
}

/**
 * Locations of secret values in a parsed config, as `<key path>: <what>`. Reads
 * structure the text scan cannot: `{ key: API_TOKEN, value: … }` pairs, where
 * the name and the value sit on different lines.
 */
export function secretsInConfig(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => secretsInConfig(item, `${path}[${i}]`));
  }
  if (value === null || typeof value !== 'object') return [];

  const entries = Object.entries(value as Record<string, unknown>);
  const named = (value as Record<string, unknown>)['key'] ?? (value as Record<string, unknown>)['name'];
  return entries.flatMap(([key, child]) => {
    const at = path === '' ? key : `${path}.${key}`;
    const name = key === 'value' && typeof named === 'string' ? named : key;
    if (typeof child !== 'string') return secretsInConfig(child, at);
    return holdsSecret(name) && !isReference(child) ? [`${at}: literal value for ${name}`] : [];
  });
}

function holdsSecret(name: string): boolean {
  return SECRET_NAME.test(name) && !POINTER_NAME.test(name);
}

/**
 * Whether a value stands in for a secret instead of being one: an expansion
 * (`$X`, `${X}`, `$(…)`, `{{ x }}`), a `<placeholder>`, another variable's name,
 * a setting such as `true` or a count, or nothing at all. A default baked into an
 * expansion (`${X:-literal}`) is judged as the value it is.
 */
function isReference(value: string): boolean {
  const v = value.trim();
  const fallback = /^\$\{\w+:?[-=](.*)\}$/.exec(v)?.[1];
  if (fallback !== undefined) return isReference(fallback);
  return (
    v === '' ||
    /^(?:\$[A-Za-z_{(]|\{\{|<[^>]*>?$|\.{3}|…)/.test(v) ||
    /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(v) ||
    /^(?:true|false|null|\d{1,6})$/i.test(v)
  );
}
