import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describeSecretOffenses, scanDiffForSecretValues } from '../../src/library/secret-diff.js';

// The secret-value gate proof: the leaking diff puts a signing key and a database
// password where the clean twin has references. Both diffs also carry strings that
// are random without being credentials, so the pair pins precision as well.

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'secret-value-leak');

function readDiff(name: string): string {
  return readFileSync(join(fixtureDir, name), 'utf8');
}

describe('secret-value-leak fixture (secret-value gate)', () => {
  it('PASSES on references, a fake test key, and random strings that are not credentials', () => {
    expect(scanDiffForSecretValues(readDiff('change.clean.diff'))).toEqual([]);
  });

  it('FAILS on the leaked values, naming file, line, and kind but not the value', () => {
    const offenses = scanDiffForSecretValues(readDiff('change.leaking.diff'));
    expect(offenses).toEqual([
      { path: 'deploy/app.env', line: 4, kind: 'password in a URL' },
      { path: 'src/payments/client.ts', line: 15, kind: 'secret assignment' },
    ]);
    const message = describeSecretOffenses(offenses);
    expect(message).toContain('src/payments/client.ts:15: secret assignment');
    expect(message).not.toMatch(/Y2Y0wz|soSmdp/);
  });
});
