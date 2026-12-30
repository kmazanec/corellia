/** The name a change is recorded under. */

import type { Context } from 'hono';

import type { ApiEnv } from './auth.js';

/** The signed-in user's GitHub login, or a phrase no login can be for the holder of the operator token. */
export const actorOf = (c: Context<ApiEnv>): string => c.get('caller').user?.login ?? 'operator token';
