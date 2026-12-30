/**
 * Text a model or a web page wrote, against the patterns that read it. None of it
 * may hold the process up: other trees share it, and so do their deadlines.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFileTools } from '../../src/engine/tools.js';
import { extractText } from '../../src/engine/web-extract.js';
import { secretsInText } from '../../src/library/deploy-kit/secrets.js';
import { parseYaml } from '../../src/library/deploy-kit/config-yaml.js';
import { exportedSymbols } from '../../src/library/exported-symbols.js';
import { scanImports } from '../../src/library/imports.js';
import { findExemplar } from '../../src/library/retrieval.js';
import { compareFailures } from '../../src/library/script-failures.js';
import { findSecretValues, maskSecretValues } from '../../src/library/secret-values.js';
import { credentialSpans } from '../../src/library/semantic-search/withheld.js';
import { exportedSymbols as indexedSymbols } from '../../src/library/symbol-scan.js';
import { testCases } from '../../src/library/test-cases.js';
import { lexicalRelevance } from '../../src/memory/relevance.js';
import { makeGoal } from './stubs.js';

/** Exponential on a run of x: each one more doubles the time. */
const SLOW_PATTERN = '(x+x+)+y';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'slow-patterns-'));
  writeFileSync(join(root, 'notes.txt'), `${'x'.repeat(32)}\n`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('a search with a pattern that never ends is given up, and the rest of the process keeps running', async () => {
  const { search } = createFileTools(root);
  let ticks = 0;
  const other = setInterval(() => ticks++, 50);
  const [searched, exemplar] = await Promise.all([
    search.execute(makeGoal(), { pattern: SLOW_PATTERN }),
    findExemplar(SLOW_PATTERN, { repoRoot: root }),
  ]);
  clearInterval(other);
  expect(searched).toMatchObject({ ok: false });
  expect(searched.output).toMatch(/^search: .*simpler/);
  expect(exemplar.text).toMatch(/^find_exemplar: .*simpler/);
  expect(ticks).toBeGreaterThan(10);
});

/** Milliseconds a piece of work takes, on a machine that runs other things too. */
function timed(work: () => unknown): number {
  const started = performance.now();
  work();
  return performance.now() - started;
}

const HALF_MEGABYTE = 512 * 1024;
const fill = (unit: string, length = HALF_MEGABYTE): string => unit.repeat(Math.ceil(length / unit.length));

it.each(['<', '<script>', '<style ', '<noscript>', '<!--', '</p', '</p ', '<br ', '&#1', ' ', '\n ', '<a href="'])(
  'a page that repeats %j is read in time that grows with its size',
  (unit) => expect(timed(() => extractText(fill(unit)))).toBeLessThan(2_000),
);

it.each([
  'a', 'a:', 'a: a', 'token=', 'token: ', "token='", 'eyAAAAAAAAAAAA.', 'sk-a-', 'sk-', 'sha256-', 'data:', 'data:a;base64,',
  'a://', 'http://a:', 'Bearer ', 'token:a ', '-----BEGIN PRIVATE KEY-----', '-', 'a-', 'ey-', '1', ' ', '\n', 'pwd=Ab1xyz9q ',
])('a long line that repeats %j is scanned for secrets in time that grows with its length', (unit) => {
  expect(timed(() => findSecretValues(`token ${fill(unit)}`, { unquotedValues: true }))).toBeLessThan(5_000);
});

const failedRun = (fullOutput: string) =>
  ({ ok: false, exitStatus: 1, output: '', fullOutput, durationMs: 1, timedOut: false });
const compared = (output: string): unknown => compareFailures(failedRun(output), failedRun(output));

it.each<[string, string, (text: string) => unknown]>([
  ['a Python file with blank lines', '\n', (text) => {
    writeFileSync(join(root, 'blank.py'), text);
    return scanImports(root);
  }],
  ['a Python file with stacked decorators', '@\n', (text) => testCases('test_a.py', text)],
  ['an export list with spaces', ' ', (text) => exportedSymbols(`export { a${text}b };`)],
  ['an indexed export list with spaces', ' ', (text) => indexedSymbols(`export { a${text}b };`, 10)],
  ['a region with a token that never ends', 'ey-', credentialSpans],
  ['a region with a scheme that never ends', 'a-', credentialSpans],
  ['a deploy file with a name that never ends', 'a-', secretsInText],
  ['a deploy config with a key padded by spaces', ' ', (text) => parseYaml(`a${text}b: 1`)],
  ['a test run that prints digits', '1', compared],
  ['a test name padded by spaces', ' ', (text) => compared(`FAIL a${text}b`)],
  ['a memory with a path that never starts', 'a-', (text) => lexicalRelevance({ topic: 'a memory', scope: [] }, [`memory ${text}`])],
])('%s is read in time that grows with its length', (_what, unit, read) => {
  expect(timed(() => read(fill(unit, 128 * 1024)))).toBeLessThan(2_000);
});

const VALUE = ['q7VdRz', 'M2xKp9', 'TbW4sL', 'c8NfJh'].join('');

it('a secret in a long line is found wherever it sits, once, at its own line', () => {
  for (const at of [0, 3_990, 4_090, 100_000, 199_990]) {
    const line = `${'ab, '.repeat(at / 4)}apiKey: "${VALUE}", ${'ab, '.repeat((200_000 - at) / 4)}`;
    const text = `first\n${line}\nlast`;
    const found = findSecretValues(text);
    expect(found).toMatchObject([{ line: 2, kind: 'secret assignment', plausible: true }]);
    expect(text.slice(found[0]!.start, found[0]!.end)).toBe(VALUE);
    expect(maskSecretValues(text)).toBe(text.replace(VALUE, '[secret assignment withheld]'));
  }
});
