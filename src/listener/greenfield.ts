/**
 * Admission for a commission whose target has no commits yet: bootstrap the
 * repo, and give the tree a check vocabulary to build towards.
 */

import { resolve } from 'node:path';
import type { CommissionInput } from '../contract/brief.js';
import { bootstrapRepo } from '../engine/repo-bootstrap.js';
import type { DeclaredScripts } from '../library/script-runner.js';

/**
 * The scripts a greenfield tree may cite when its commission declares none. The
 * scaffold creates them; naming them up front is what lets the acceptance
 * criteria, minted before any code exists, be checks that can run. Each name is
 * its own npm script's name, so nothing has to be told the mapping. (`setup`, not
 * `install`: npm runs a script called `install` from inside `npm install`.)
 */
export const GREENFIELD_SCRIPTS: DeclaredScripts = {
  setup: 'npm-script:setup',
  typecheck: 'npm-script:typecheck',
  test: 'npm-script:test',
};

/** The scripts a commission's tree may run: its own, over the defaults when greenfield. */
export function declaredScriptsFor(input: CommissionInput): DeclaredScripts | undefined {
  return input.greenfield === true
    ? { ...GREENFIELD_SCRIPTS, ...input.declaredScripts }
    : input.declaredScripts;
}

/**
 * The declared checks a commission's tree may cite without being held to them. A
 * greenfield default nobody declared is a vocabulary, not part of what was asked.
 */
export function optionalChecksFor(input: CommissionInput): string[] {
  const defaults =
    input.greenfield === true
      ? Object.keys(GREENFIELD_SCRIPTS).filter((name) => input.declaredScripts?.[name] === undefined)
      : [];
  return [...(input.optionalChecks ?? []), ...defaults];
}

/**
 * Give the repo the engine's trees run against its first commit.
 *
 * @throws When no repo root is known, when the commission names a different one
 *   (the tree would run elsewhere), or when the target is not plainly empty.
 */
export function bootstrapTarget(input: CommissionInput, engineRepoRoot: string | undefined): void {
  if (engineRepoRoot === undefined) {
    throw new Error('A greenfield commission needs a front door bound to a repo root.');
  }
  if (input.repoRoot !== undefined && resolve(input.repoRoot) !== resolve(engineRepoRoot)) {
    throw new Error(
      `Greenfield commission names repo root "${input.repoRoot}", but its tree would run in "${engineRepoRoot}".`,
    );
  }
  bootstrapRepo(engineRepoRoot);
}
