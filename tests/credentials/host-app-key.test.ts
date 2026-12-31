import { describe, expect, it } from 'vitest';

import { hostAppKey } from '../../src/credentials/host-app-key.js';

describe('hostAppKey', () => {
  it('reads a PEM whose newlines were written as \\n in an env file', () => {
    expect(hostAppKey({ GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: 'BEGIN\\nbody\\nEND' })).toEqual({
      appId: '1',
      privateKey: 'BEGIN\nbody\nEND',
    });
  });

  it('is null when neither is set, and refuses half a key', () => {
    expect(hostAppKey({ GITHUB_APP_ID: '', GITHUB_APP_PRIVATE_KEY: '' })).toBeNull();
    expect(() => hostAppKey({ GITHUB_APP_ID: '1' })).toThrow(/set both or neither/);
  });
});
