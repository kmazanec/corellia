/**
 * Whether a repo is one the factory's workers can build and test. The worker
 * image ships Node alone, and a repo's own scripts run inside it.
 */

import type { RepoStack } from '../db/schema.js';

/** What GitHub calls a repo that is, or usually comes with, a Node project. */
const NODE_LANGUAGES: ReadonlySet<string> = new Set(['TypeScript', 'JavaScript', 'Vue', 'Svelte', 'Astro', 'MDX', 'HTML', 'CSS', 'SCSS']);

/** A caution for people, or null. GitHub names only the main language, so this never stops anyone. */
export function stackWarning(stack: RepoStack | null): string | null {
  const language = stack?.language ?? null;
  if (language === null || NODE_LANGUAGES.has(language)) return null;
  return `GitHub says this repo is mostly ${language}, and workers run Node only: scripts that need anything else will fail`;
}
