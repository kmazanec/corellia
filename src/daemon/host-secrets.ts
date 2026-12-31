/**
 * Keeping the host's secrets out of a worker's child processes.
 *
 * A worker runs other people's repos, and git, their hooks, and their scripts
 * all run as its children. Taking the secrets out of `process.env` means no
 * child inherits one, whatever code spawns it, and nothing in the engine can
 * reach a key it was not handed (ADR-053).
 */

import { houseModelKeys } from '../brains/model-env.js';
import { scrubEnv } from '../engine/scrub-env.js';

/**
 * Remove every secret from `env` in place and return the environment as it was.
 * A secret is what {@link scrubEnv} calls one by its name, or a key the model
 * catalog reads, whatever the operator named it.
 */
export function withholdSecrets(env: NodeJS.ProcessEnv = process.env): Readonly<NodeJS.ProcessEnv> {
  const host = { ...env };
  const benign = scrubEnv(host);
  for (const name of Object.keys(houseModelKeys(host))) delete benign[name];
  for (const name of Object.keys(host)) {
    if (!(name in benign)) delete env[name];
  }
  return host;
}
