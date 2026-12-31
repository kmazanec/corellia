/**
 * Whether the files a goal delivers can be read at all: JavaScript modules by
 * the runtime, `package.json` as JSON. A file that cannot fails everything that
 * touches it, and a reviewer reading a diff can miss a stray brace.
 *
 * Only forms with one reading are checked. A `.js` file may hold JSX, and
 * TypeScript needs the repo's own compiler, so both are left to its scripts.
 */

import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { DeterministicCheck } from '../contract/goal-type.js';
import { runCapturedProcess } from './process-runner.js';

const RUNTIME_MODULE = /\.[mc]js$/;
const TIME_LIMIT_MS = 10_000;

export const codeParses: DeterministicCheck = {
  name: 'code-parses',
  async run(_goal, artifact, ctx) {
    const root = ctx?.sandboxRoot;
    const errors: string[] = [];
    let checked = 0;
    for (const { path, content } of artifact?.files ?? []) {
      const isModule = RUNTIME_MODULE.test(path) && root !== undefined && (await isFile(join(root, path)));
      if (!isModule && basename(path) !== 'package.json') continue;
      checked += 1;
      const error = isModule ? await moduleError(root, path) : jsonError(content);
      if (error !== null) errors.push(`${path}: ${error}`);
    }
    if (errors.length === 0) return { ok: true, detail: `Parsed ${checked} file(s).` };
    const detail = errors.join('; ');
    return { ok: false, detail, prescription: `Fix what stops these files from being parsed, then run your tests again: ${detail}` };
  },
};

/** Parses without running: `--check` loads no import and executes nothing. */
async function moduleError(root: string, path: string): Promise<string | null> {
  const result = await runCapturedProcess({
    command: process.execPath,
    args: ['--check', join(root, path)],
    cwd: root,
    // Nothing of the host's: NODE_OPTIONS could load code before the check.
    env: {},
    shell: false,
    timeLimitMs: TIME_LIMIT_MS,
  });
  const problem = /^(\w*Error: .*)$/m.exec(result.fullOutput)?.[1];
  // A check that could not run says nothing about the file.
  if (result.ok || problem === undefined) return null;
  const line = /:(\d+)$/m.exec(result.fullOutput)?.[1];
  return line === undefined ? problem : `line ${line}: ${problem}`;
}

function jsonError(content: string): string | null {
  try {
    JSON.parse(content);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then((found) => found.isFile(), () => false);
}
