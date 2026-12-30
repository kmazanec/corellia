import { describe, expect, it } from 'vitest';
import type { ScriptResult } from '../../src/contract/tool.js';
import { compareFailures } from '../../src/library/script-failures.js';

const red = (output: string, over: Partial<ScriptResult> = {}): ScriptResult => ({
  ok: false,
  exitStatus: 1,
  output,
  fullOutput: output,
  durationMs: 1,
  timedOut: false,
  ...over,
});

/** One failing run per runner: the output before, and the line a second failure adds. */
const RUNNERS: Record<string, { before: string; moved: string; added: string; names: string }> = {
  vitest: {
    before: ' ❯ tests/tax.test.ts (2 tests | 1 failed) 8ms\n   × tax > taxes a sale 7ms\n FAIL  tests/tax.test.ts > tax > taxes a sale\nAssertionError: expected +0 to be 20\n Test Files  1 failed (1)\n      Tests  1 failed | 1 passed (2)\n   Duration  215ms\n',
    moved: ' ❯ tests/tax.test.ts (3 tests | 1 failed) 12ms\n   × tax > taxes a sale 11ms\n FAIL  tests/tax.test.ts > tax > taxes a sale\nAssertionError: expected +0 to be 20\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 4 passed (5)\n   Duration  981ms\n',
    added: ' FAIL  tests/sum.test.ts > adds\n',
    names: 'tests/tax.test.ts > tax > taxes a sale',
  },
  jest: {
    before: 'FAIL src/tax.test.js (5.2 s)\n  ● tax › taxes a sale\n\nTests:       1 failed, 3 passed, 4 total\n',
    moved: 'FAIL src/tax.test.js\n  ● tax › taxes a sale\n\nTests:       1 failed, 9 passed, 10 total\n',
    added: '  ● sum › adds\n',
    names: 'tax › taxes a sale',
  },
  'node --test': {
    before: 'not ok 1 - taxes a sale\n  duration_ms: 1.2\n# pass 1\n# fail 1\n',
    moved: 'ok 1 - prints\nnot ok 2 - taxes a sale\n  duration_ms: 3.4\n# pass 2\n# fail 1\n',
    added: 'not ok 3 - adds\n',
    names: 'taxes a sale',
  },
  'node --test, spec reporter': {
    before: '✖ taxes a sale (1.2ms)\nℹ fail 1\n\n✖ failing tests:\n\n✖ taxes a sale (1.2ms)\n',
    moved: '✔ prints (0.2ms)\n✖ taxes a sale (3.4ms)\nℹ fail 1\n\n✖ failing tests:\n\n✖ taxes a sale (3.4ms)\n',
    added: '✖ adds (0.1ms)\n',
    names: 'taxes a sale',
  },
  tsc: {
    before: "src/tax.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.\n",
    moved: "src/tax.ts(41,5): error TS2322: Type 'string' is not assignable to type 'number'.\n",
    added: "src/tax.ts(42,5): error TS2322: Type 'string' is not assignable to type 'number'.\n",
    names: "src/tax.ts: TS2322: Type 'string' is not assignable to type 'number'.",
  },
  'tsc --pretty': {
    before: '\u001b[96msrc/tax.ts\u001b[0m:\u001b[93m3\u001b[0m:\u001b[93m5\u001b[0m - \u001b[91merror\u001b[0m\u001b[90m TS2304: \u001b[0mCannot find name x.\n\nFound 1 error in src/tax.ts:3\n',
    moved: '\u001b[96msrc/tax.ts\u001b[0m:\u001b[93m9\u001b[0m:\u001b[93m5\u001b[0m - \u001b[91merror\u001b[0m\u001b[90m TS2304: \u001b[0mCannot find name x.\n\nFound 1 error in src/tax.ts:9\n',
    added: '\u001b[96msrc/sum.ts\u001b[0m:\u001b[93m3\u001b[0m:\u001b[93m5\u001b[0m - \u001b[91merror\u001b[0m\u001b[90m TS2304: \u001b[0mCannot find name x.\n',
    names: 'src/tax.ts: TS2304: Cannot find name x.',
  },
  eslint: {
    before: '/repo/src/tax.ts\n  3:5  error  x is never used  no-unused-vars\n\n✖ 1 problem (1 error, 0 warnings)\n',
    moved: '/repo/src/tax.ts\n  9:5  error  x is never used  no-unused-vars\n\n✖ 2 problems (1 error, 1 warning)\n',
    added: '/repo/src/sum.ts\n  3:5  error  x is never used  no-unused-vars\n',
    names: '/repo/src/tax.ts: x is never used no-unused-vars',
  },
  pytest: {
    before: 'FAILED tests/test_tax.py::test_sale - assert 0 == 20\n=== 1 failed, 2 passed in 0.12s ===\n',
    moved: 'FAILED tests/test_tax.py::test_sale - assert 0 == 20\n=== 1 failed, 7 passed in 0.31s ===\n',
    added: 'FAILED tests/test_sum.py::test_adds - assert 1 == 2\n',
    names: 'tests/test_tax.py::test_sale',
  },
  'go test': {
    before: '--- FAIL: TestSale (0.00s)\nFAIL\nFAIL\tshop/tax\t0.012s\n',
    moved: '--- FAIL: TestSale (0.01s)\nFAIL\nFAIL\tshop/tax\t0.400s\nok  \tshop/receipt\t0.1s\n',
    added: '--- FAIL: TestAdds (0.00s)\n',
    names: 'TestSale',
  },
  'cargo test': {
    before: 'test tax::sale ... FAILED\ntest result: FAILED. 1 passed; 1 failed; 0 ignored\n',
    moved: 'test tax::sale ... FAILED\ntest result: FAILED. 9 passed; 1 failed; 0 ignored\n',
    added: 'test sum::adds ... FAILED\n',
    names: 'tax::sale',
  },
};

describe('compareFailures', () => {
  it.each(Object.entries(RUNNERS))('reads %s: the same failures elsewhere are the same, one more is new', (_name, run) => {
    const before = red(run.before);
    const same = compareFailures(before, red(run.moved));
    expect(same.kind).toBe('same');
    expect(same.kind === 'same' && same.failures).toContain(run.names);
    expect(compareFailures(before, red(run.moved + run.added)).kind).toBe('new');
  });

  it('counts a failure whose name was already there once more as new', () => {
    const line = "src/tax.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.\n";
    expect(compareFailures(red(line), red(line + line)).kind).toBe('new');
  });

  it('is not fooled by a failure it cannot name', () => {
    const { before } = RUNNERS['vitest']!;
    expect(compareFailures(red(before), red(before.replace('Tests  1 failed', 'Tests  2 failed'))).kind).toBe('new');
    expect(compareFailures(red(before), red(`${before}ReferenceError: total is not defined\n`)).kind).toBe('new');
  });

  it('treats fewer failures as nothing new', () => {
    const one = 'not ok 1 - taxes a sale\n# fail 1\n';
    expect(compareFailures(red('not ok 1 - taxes a sale\nnot ok 2 - adds\n# fail 2\n'), red(one)).kind).toBe('same');
  });

  it.each([
    ['a run that timed out', red('not ok 1 - a\n', { timedOut: true, exitStatus: null })],
    ['a run that was cut short', red('not ok 1 - a\n', { outputTruncated: true, exitStatus: null })],
    ['another exit status', red('not ok 1 - a\n', { exitStatus: 2 })],
    ['output that names no failure', red('something went wrong\n')],
  ])('refuses to compare with %s', (_name, other) => {
    const known = red('not ok 1 - a\n');
    expect(compareFailures(known, other).kind).toBe('incomparable');
    expect(compareFailures(other, known).kind).toBe('incomparable');
  });
});
