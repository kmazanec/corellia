/** Loading a reviewed `commissions/<id>.ts` artifact, for the scripts that run one. */

import { resolve } from 'node:path';

import type { CommissionDoc } from '../commissions/types.js';
import type { DeclaredScripts } from '../src/library/script-runner.js';

/**
 * The entry points a tree may run in a repo that already exists: the standard
 * verification trio, so a build can keep them green, and the shape report that
 * commission constraints ask for. A commission's own declared scripts layer over
 * these for its tree.
 */
export const REPO_SCRIPTS: DeclaredScripts = {
  test: 'npm-script:test',
  typecheck: 'npm-script:typecheck',
  lint: 'npm-script:lint',
  'code-shape': 'npm-script:code-shape',
};

/** Read the artifact, or end the process with what is wrong with it. */
export async function loadCommissionDoc(id: string): Promise<CommissionDoc> {
  const artifactPath = resolve('commissions', `${id}.ts`);
  let doc: CommissionDoc;
  try {
    doc = ((await import(artifactPath)) as { default: CommissionDoc }).default;
  } catch (err) {
    console.error(`Could not load commission artifact: ${artifactPath}`);
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  if (doc.commission.id !== id) {
    console.error(`Artifact id "${doc.commission.id}" does not match filename "${id}". Fix one so they agree.`);
    process.exit(1);
  }
  return doc;
}
