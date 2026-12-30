/**
 * What happens to an error no route handled: the caller is told that something
 * failed, and the log says where. The message is kept out of both, because one
 * from the database driver can quote the whole statement with its values, and
 * those are what people typed: commissions, answers, settings.
 */

import type { ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';

import type { ApiEnv } from './auth.js';

export const onUnexpected: ErrorHandler<ApiEnv> = (err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  console.error(`[console] ${c.req.method} ${c.req.routePath} failed: ${whereItFailed(err)}`);
  return c.json({ error: 'something went wrong here; the factory log says where' }, 500);
};

/** The error's kind and code, those of what caused it, and its stack without the message. */
function whereItFailed(err: Error): string {
  const kinds: string[] = [];
  for (let at: unknown = err; at instanceof Error; at = at.cause) {
    const { code } = at as { code?: unknown };
    kinds.push(typeof code === 'string' ? `${at.name} ${code}` : at.name);
  }
  // The stack repeats the message, which can hold lines that look like frames.
  const frames = (err.stack ?? '').replace(err.message, '').split('\n').filter((line) => /^\s+at /.test(line));
  return [kinds.join(', caused by '), ...frames].join('\n');
}
