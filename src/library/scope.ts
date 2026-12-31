import { posix } from 'node:path';

/**
 * Whether `path` is `prefix` or sits below it. Both are repo-relative; `.` is the
 * whole repo, and `./` in front or `/` behind makes no difference.
 */
export function pathWithin(prefix: string, path: string): boolean {
  const base = cleaned(prefix);
  const inner = cleaned(path);
  if (base === '.') return !inner.startsWith('/') && inner !== '..' && !inner.startsWith('../');
  return inner === base || inner.startsWith(`${base}/`);
}

/** Whether every path `inner` allows is one `outer` allows. An empty scope is the whole repo. */
export function scopeWithin(outer: readonly string[], inner: readonly string[]): boolean {
  const paths = inner.length === 0 ? ['.'] : inner;
  return outer.length === 0 || paths.every((path) => outer.some((prefix) => pathWithin(prefix, path)));
}

function cleaned(path: string): string {
  const normalized = posix.normalize(path);
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}
