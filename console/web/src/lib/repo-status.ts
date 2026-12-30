/** How a repo stands in the registry, and what to do about it when it takes no jobs. */

import type { RegisteredRepo } from '../api/repos';
import type { Tone } from '../components/Mark';

const AGAIN = 'An admin of the repo and its org can enable it again.';

export const REPO_STATUS: Record<RegisteredRepo['status'], { tone: Tone; label: string; meaning: string }> = {
  ready: { tone: 'good', label: 'Takes jobs', meaning: 'People who can write to it on GitHub can start jobs on it.' },
  pending: { tone: 'waiting', label: 'Being prepared', meaning: 'It takes jobs once it is ready.' },
  error: { tone: 'bad', label: 'Has a problem', meaning: `It takes no new jobs. ${AGAIN}` },
  disabled: { tone: 'off', label: 'Disabled', meaning: `It takes no new jobs, and queued ones wait. ${AGAIN}` },
  revoked: { tone: 'bad', label: 'Out of reach', meaning: `The App lost access to it on GitHub, so it takes no jobs. Give the App access again; then an admin of the repo and its org can enable it.` },
};
