/** Which model key an org's next job would run on, by the rule of ADR-063, and how to say so. */

export type KeyInUse = 'own' | 'wrong-kind' | 'free' | 'billed' | 'none';

export function keyInUse(org: { providers: readonly string[]; houseKeyAllowed: boolean; paymentReady: boolean }): KeyInUse {
  if (org.providers.includes('openrouter')) return 'own';
  if (org.providers.length > 0) return 'wrong-kind';
  if (org.houseKeyAllowed) return 'free';
  return org.paymentReady ? 'billed' : 'none';
}

/** What an org's next jobs do with no change, or after one. */
export function nextJobs(login: string, key: KeyInUse): string {
  switch (key) {
    case 'own':
      return `${login}'s jobs run on its own OpenRouter key.`;
    case 'wrong-kind':
      return `No new job of ${login} can start: every job needs an OpenRouter key, and ${login} has only another kind.`;
    case 'free':
      return `${login}'s jobs run on the factory's key, free of charge.`;
    case 'billed':
      return `${login}'s jobs run on the factory's key, and ${login} pays for what they use.`;
    case 'none':
      return `No new job of ${login} can start: it has no model key.`;
  }
}
