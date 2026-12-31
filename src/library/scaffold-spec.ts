/** The typed input of `scaffold-project`: what the first skeleton must contain. */

import type { InputValidator } from '../contract/goal-type.js';
import { structuredSpecInput } from './input-contracts.js';
import { isRepoRelativePath } from './worktree-files.js';

export const SCAFFOLD_PROJECT = 'scaffold-project';

export interface ScaffoldSpec {
  /** Language, runtime, and test runner, in the operator's words. */
  stack: string;
  /** The file every later goal builds against, and the names it must export. */
  contract: { path: string; exports: string[] };
  /**
   * Declared script names, not commands. `install` is absent only for a project
   * with no dependencies.
   */
  scripts: { install?: string; typecheck: string; test: string };
}

export const SCAFFOLD_SPEC_SCHEMA = {
  type: 'object',
  properties: {
    stack: { type: 'string' },
    contract: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        exports: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['path', 'exports'],
    },
    scripts: {
      type: 'object',
      properties: {
        install: { type: 'string' },
        typecheck: { type: 'string' },
        test: { type: 'string' },
      },
      required: ['typecheck', 'test'],
    },
  },
  required: ['stack', 'contract', 'scripts'],
  additionalProperties: true,
};

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

export const scaffoldSpecInput: InputValidator = (spec) => {
  const shape = structuredSpecInput(spec);
  if (shape !== null) return shape;
  const { stack, contract, scripts } = spec as Partial<ScaffoldSpec>;

  if (!isText(stack)) return 'spec.stack must name the language, runtime, and test runner';
  if (!isRepoRelativePath(contract?.path)) {
    return 'spec.contract.path must be the repo-relative path of the contract file';
  }
  const names: unknown = contract?.exports;
  if (!Array.isArray(names) || names.length === 0 || !names.every((n) => typeof n === 'string' && IDENTIFIER.test(n))) {
    return 'spec.contract.exports must list the names the contract file exports';
  }
  if (!isText(scripts?.typecheck) || !isText(scripts?.test)) {
    return 'spec.scripts must name the declared "typecheck" and "test" scripts';
  }
  if (scripts?.install !== undefined && !isText(scripts.install)) {
    return 'spec.scripts.install must name a declared script when present';
  }
  return null;
};

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
