/**
 * How much one request may bring. JSON is parsed and written on the one thread
 * that serves every caller, so nobody may hold it with a body no real request
 * needs. Each schema bounds its own members; these are the bounds they share.
 */

import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';

/** Room for the longest commission {@link TEXT_MAX} allows, with its other lists as long as people make them. */
const BODY_MAX_BYTES = 1024 * 1024;

/** The longest prose anybody sends: a commission's description, which may carry a long issue whole. */
export const TEXT_MAX = 64 * 1024;
/** One line or paragraph in a list, such as a constraint. */
export const LINE_MAX = 4_000;
export const PATH_MAX = 1_024;
export const URL_MAX = 2_048;
/** Entries in any one list. */
export const LIST_MAX = 200;
/** An id in a path or a body. A goal's holds the ids of the goals above it. */
export const ID_MAX = 2_000;

/** Refuses a body over the limit before any of it is parsed. */
export const limitBody: MiddlewareHandler = bodyLimit({
  maxSize: BODY_MAX_BYTES,
  onError: (c) => c.json({ error: `the request is larger than ${BODY_MAX_BYTES / 1024} KB` }, 413),
});
