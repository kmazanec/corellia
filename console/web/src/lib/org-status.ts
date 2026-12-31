/** How the App stands on an org, and who can change that. */

import type { Org } from '../api/orgs';
import type { Tone } from '../components/Mark';

export const ORG_STATUS: Record<Org['status'], { tone: Tone; label: string; fix: ((login: string) => string) | null }> = {
  active: { tone: 'good', label: 'Installed', fix: null },
  suspended: {
    tone: 'bad',
    label: 'Suspended',
    fix: (login) => `The App is suspended on ${login}, so none of its jobs can start. An owner of ${login} can resume it on GitHub.`,
  },
  uninstalled: {
    tone: 'bad',
    label: 'Uninstalled',
    fix: (login) => `The App is no longer installed on ${login}, so none of its jobs can start. An owner of ${login} can install it again on GitHub.`,
  },
};
