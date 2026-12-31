import { describe, expect, it } from 'vitest';

import { modelKeyChoice } from '../../server/src/factory';
import { keyInUse, type KeyInUse } from '../src/lib/key-in-use';

describe('keyInUse', () => {
  it('names the key the factory would choose, whatever an org has', () => {
    const terms = { customerId: 'cus_1', markupBps: 2000 };
    for (const providers of [[], ['openrouter'], ['anthropic'], ['anthropic', 'openrouter']]) {
      for (const houseKeyAllowed of [false, true]) {
        for (const paymentReady of [false, true]) {
          const choice = modelKeyChoice({ login: 'acme', houseKeyAllowed, billing: paymentReady ? { state: 'ready', terms } : { state: 'unset' } }, providers);
          expect(keyInUse({ providers, houseKeyAllowed, paymentReady }), JSON.stringify({ providers, houseKeyAllowed, paymentReady })).toBe(nameOf(choice, providers));
        }
      }
    }
  });
});

function nameOf(choice: ReturnType<typeof modelKeyChoice>, providers: string[]): KeyInUse {
  if ('problem' in choice) return providers.length > 0 ? 'wrong-kind' : 'none';
  if (choice.source === 'org') return 'own';
  return choice.billed === null ? 'free' : 'billed';
}
