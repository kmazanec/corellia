/**
 * What an author's own checks showed, for the judge of its work. A leaf can hand
 * over a change while the test it wrote still fails, and nothing in the artifact
 * says so. The event log does.
 */

import type { EventStore } from '../contract/events.js';

const MAX_LISTED = 5;

/** A note naming the commands a goal ran whose last run failed, or empty when there are none. */
export async function failingOwnRuns(store: EventStore, goalId: string): Promise<string> {
  const lastExit = new Map<string, number | null>();
  for (const event of await store.list({ goalId, type: 'script-ran' })) {
    if (event.type !== 'script-ran') continue;
    // Re-inserted, so the order is that of each command's last run.
    lastExit.delete(event.command);
    lastExit.set(event.command, event.exitStatus);
  }
  const failing = [...lastExit].filter(([, exitStatus]) => exitStatus !== 0).slice(-MAX_LISTED);
  if (failing.length === 0) return '';
  const listed = failing.map(([command, exitStatus]) => `- \`${command}\` (${exitStatus === null ? 'did not finish' : `exit ${exitStatus}`})`);
  return (
    `\n\nThe author's own commands whose last run failed, from the event log:\n${listed.join('\n')}\n` +
    'A test or check in this list that covers the change means the change is not shown to work: that is a gating ' +
    'finding, unless the failure plainly comes from elsewhere. A search that found nothing also exits 1.'
  );
}
