/** The typed input of `prepare-deploy`: where the app will run and where the kit's files go. */

import type { InputValidator } from '../../contract/goal-type.js';
import { structuredSpecInput } from '../input-contracts.js';
import { isRepoRelativePath } from '../worktree-files.js';

/**
 * The argument a human must pass before a deploy script does anything. One
 * distinctive spelling, so the factory's own shell can refuse any command that
 * carries it.
 */
export const CONFIRM_FLAG = '--confirm-deploy';

export interface DeploySpec {
  /** The hosting target, in the operator's words (a provider, a Docker host, …). */
  target: string;
  /** Provider config: .json, .toml, .yaml, or .yml. */
  configPath: string;
  /** The one-command deploy script, .sh. */
  scriptPath: string;
  /** The human's checklist, .md. */
  checklistPath: string;
  /** The URL path that answers 2xx when the app is up, e.g. /healthz. */
  healthPath: string;
}

export const DEPLOY_SPEC_SCHEMA = {
  type: 'object',
  properties: {
    target: { type: 'string' },
    configPath: { type: 'string' },
    scriptPath: { type: 'string' },
    checklistPath: { type: 'string' },
    healthPath: { type: 'string' },
  },
  required: ['target', 'configPath', 'scriptPath', 'checklistPath', 'healthPath'],
  additionalProperties: true,
};

const FILE_FIELDS = [
  ['configPath', /\.(json|toml|ya?ml)$/, '.json, .toml, .yaml, or .yml'],
  ['scriptPath', /\.sh$/, '.sh'],
  ['checklistPath', /\.md$/, '.md'],
] as const;

export const deploySpecInput: InputValidator = (spec) => {
  const shape = structuredSpecInput(spec);
  if (shape !== null) return shape;
  const s = spec as Partial<DeploySpec>;

  if (typeof s.target !== 'string' || s.target.trim() === '') {
    return 'spec.target must name where the app will run';
  }
  for (const [field, extension, allowed] of FILE_FIELDS) {
    const path = s[field];
    if (!isRepoRelativePath(path) || !extension.test(path)) {
      return `spec.${field} must be a repo-relative ${allowed} path`;
    }
  }
  if (typeof s.healthPath !== 'string' || !/^\/[A-Za-z0-9._~/-]*$/.test(s.healthPath)) {
    return 'spec.healthPath must be the URL path that answers when the app is up, e.g. "/healthz"';
  }
  return null;
};
