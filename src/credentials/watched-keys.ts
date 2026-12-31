/**
 * Noticing that a provider turned down the key a run is on (ADR-053).
 *
 * Nothing a run can do mends a refused key. So the calls it makes go through a
 * fetch that sends nothing more on that key, and whoever started the run can ask
 * afterwards what stopped it, and tell the one person who can put it right.
 */

import { keyedFetch, type KeyFault } from '../brains/keyed-fetch.js';
import { MODEL_PROVIDERS } from '../brains/model-env.js';
import { CredentialRefusal } from './refusal.js';

/** Whose keys they are: an org's own, or those on the factory's host. */
export type KeyOwner = { org: string } | 'factory';

export interface WatchedKeys {
  /** For every model call made on the keys. */
  fetch: typeof fetch;
  /** Why a provider refused one of them, or null while none has. */
  refusal: () => CredentialRefusal | null;
}

/** Watch `keys`, by env name, for one run. */
export function watchKeys(keys: Readonly<Record<string, string>>, owner: KeyOwner, fetchImpl?: typeof fetch): WatchedKeys {
  let refused: CredentialRefusal | null = null;
  return {
    fetch: keyedFetch({
      keys,
      onKeyRefused: (name, fault) => {
        refused ??= new CredentialRefusal(`${whatToDo(owner, name, fault)}. Then commission the job again.`);
      },
      ...(fetchImpl !== undefined ? { fetchImpl } : {}),
    }),
    refusal: () => refused,
  };
}

function whatToDo(owner: KeyOwner, keyName: string, fault: KeyFault): string {
  const provider = Object.values(MODEL_PROVIDERS).find(({ env }) => env === keyName)?.label ?? 'model';
  const [whose, replace] =
    owner === 'factory'
      ? [`the factory's own ${provider} API key (${keyName})`, "replace it on the factory's host"]
      : [`${owner.org}'s ${provider} API key`, "replace it in the org's settings"];
  return {
    invalid: `${whose} was rejected as invalid or revoked: ${replace}`,
    'out-of-credit': `${whose} is out of credit: top it up with ${provider}, or ${replace}`,
    forbidden: `${whose} is not allowed a model this job needs: allow the key more, or ${replace}`,
  }[fault];
}
