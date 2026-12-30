/** The gate that keeps code nothing can load from reaching a reviewer. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { codeParses } from '../../src/library/code-parses.js';
import { makeGoal } from '../engine/stubs.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'corellia-code-parses-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function check(files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const artifact = { kind: 'files' as const, files: Object.entries(files).map(([path, content]) => ({ path, content })) };
  return codeParses.run(makeGoal({ type: 'implement' }), artifact, { sandboxRoot: root });
}

it('names the file, the line, and the error, and asks for that repair', async () => {
  const verdict = await check({
    'src/cron.mjs': "import './missing.mjs';\nexport function next() {\n  return 1;\n}\n}\n",
    'src/fine.cjs': 'module.exports = 1;\n',
    'package.json': '{ "name": "x", }',
  });
  expect(verdict.ok).toBe(false);
  expect(verdict.detail).toContain("src/cron.mjs: line 5: SyntaxError: Unexpected token '}'");
  expect(verdict.detail).toMatch(/package\.json: .*JSON/);
  expect(verdict.detail).not.toContain('fine.cjs');
  expect(verdict.detail).not.toContain(root);
  expect(verdict.prescription).toContain('src/cron.mjs');
});

it('never runs the file, or resolves what it imports', async () => {
  const ran = join(root, 'ran');
  const verdict = await check({
    'side-effect.mjs': `import { writeFileSync } from 'node:fs';\nimport 'not-installed';\nwriteFileSync(${JSON.stringify(ran)}, '');\n`,
  });
  expect(verdict).toMatchObject({ ok: true });
  expect(() => rmSync(ran)).toThrow();
});

it('leaves what only the repo itself can read to the repo', async () => {
  expect(await check({ 'src/App.js': 'export const App = () => <main />;\n', 'tsconfig.json': '{ /* comments are allowed */ }' })).toMatchObject({
    ok: true,
  });
});

it('passes work that is not files, and a file that is gone', async () => {
  const goal = makeGoal({ type: 'implement' });
  expect(await codeParses.run(goal, { kind: 'text', text: 'done' }, { sandboxRoot: root })).toMatchObject({ ok: true });
  expect(await codeParses.run(goal, { kind: 'files', files: [{ path: 'gone.mjs', content: '}' }] }, { sandboxRoot: root })).toMatchObject({ ok: true });
});
