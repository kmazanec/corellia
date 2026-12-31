import type { Budget } from '../contract/goal.js';

/**
 * Validate that `v` is a well-formed Budget: an object with finite numeric
 * `attempts`, `tokens`, `toolCalls`, and `wallClockMs` fields.
 */
export function isValidBudget(v: unknown): v is Budget {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const b = v as Record<string, unknown>;
  return (['attempts', 'tokens', 'toolCalls', 'wallClockMs'] as const).every((k) => Number.isFinite(b[k]));
}
