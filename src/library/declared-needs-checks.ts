/**
 * The enforcement half of declared external needs: a declared file must be in
 * the tree with the digest recorded when it was downloaded, and a declared fact
 * must be on record with a live citation and its value must be in the product.
 *
 * A leaf is held to what its own spec declares. The root is held to what the
 * commission declares, every round, whatever the acceptance criteria say.
 *
 * These checks see declared needs only. A constant nobody declared is the code
 * judge's to catch.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CheckContext, DeterministicCheck } from '../contract/goal-type.js';
import type { ExternalEvidence } from '../contract/external-evidence.js';
import type { DeclaredAsset, DeclaredFact } from '../contract/external-needs.js';
import type { Goal } from '../contract/goal.js';
import type { Artifact } from '../contract/report.js';
import { carriesValue } from './cited-values.js';
import { declaredAssets, declaredFacts } from './external-needs.js';

/** Files larger than this are data, not a place a constant is written by hand. */
const MAX_SEARCHED_BYTES = 1024 * 1024;

export interface NeedResult {
  /** `external-asset:<path>` or `external-fact:<id>`. */
  id: string;
  ok: boolean;
  detail: string;
}

/** Holds a leaf to the files its spec declares. */
export const declaredAssetsVendored: DeterministicCheck = {
  name: 'external:assets-vendored',
  async run(goal, _artifact, ctx) {
    return summarize(await assetResults(declaredAssets(goal.spec), ctx), 'declared external file');
  },
};

/** Holds a leaf to the facts its spec declares. */
export const declaredFactsCited: DeterministicCheck = {
  name: 'external:facts-cited',
  async run(goal, artifact, ctx) {
    return summarize(await factResults(declaredFacts(goal.spec), goal, artifact, ctx), 'declared external fact');
  },
};

/** One result per file and fact the commission declared. Empty when it declared none. */
export async function commissionNeedResults(
  goal: Goal,
  artifact: Artifact | null,
  ctx: CheckContext | undefined,
): Promise<NeedResult[]> {
  if (goal.external === undefined) return [];
  return [
    ...(await assetResults(goal.external.assets ?? [], ctx)),
    ...(await factResults(goal.external.facts ?? [], goal, artifact, ctx)),
  ];
}

/**
 * Whether the file at `path` is a recorded download, byte for byte. Such a file
 * holds outside text, so rules about what the factory writes do not apply to it.
 */
export async function isUnmodifiedDownload(
  path: string,
  root: string | undefined,
  evidence: Pick<ExternalEvidence, 'assetAt'> | undefined,
): Promise<boolean> {
  if (root === undefined || evidence === undefined) return false;
  const recorded = await evidence.assetAt(path);
  return recorded !== null && recorded.sha256 === (await digestOf(join(root, path)));
}

async function assetResults(assets: DeclaredAsset[], ctx: CheckContext | undefined): Promise<NeedResult[]> {
  const results: NeedResult[] = [];
  for (const asset of assets) {
    const problem = await assetProblem(asset, ctx);
    results.push({
      id: `external-asset:${asset.path}`,
      ok: problem === null,
      detail: problem ?? `"${asset.path}" is present with its recorded digest`,
    });
  }
  return results;
}

async function assetProblem(asset: DeclaredAsset, ctx: CheckContext | undefined): Promise<string | null> {
  if (ctx?.sandboxRoot === undefined || ctx.external === undefined) {
    return `"${asset.path}" cannot be checked without a sandbox`;
  }
  const digest = await digestOf(join(ctx.sandboxRoot, asset.path));
  if (digest === null) return `"${asset.path}" is missing; download it from ${asset.url} with fetch_resource`;
  if (asset.sha256 !== undefined) {
    return digest === asset.sha256 ? null : `"${asset.path}" does not have the declared sha256 ${asset.sha256}`;
  }
  const recorded = await ctx.external.assetAt(asset.path);
  if (recorded === null || new URL(recorded.url).href !== new URL(asset.url).href) {
    return `"${asset.path}" exists but no download of it from ${asset.url} is on record; fetch it with fetch_resource`;
  }
  return digest === recorded.sha256
    ? null
    : `"${asset.path}" was changed after it was downloaded; its digest no longer matches the record`;
}

async function factResults(
  facts: DeclaredFact[],
  goal: Goal,
  artifact: Artifact | null,
  ctx: CheckContext | undefined,
): Promise<NeedResult[]> {
  const results: NeedResult[] = [];
  for (const fact of facts) {
    results.push({ id: `external-fact:${fact.id}`, ...(await factResult(fact, goal, artifact, ctx)) });
  }
  return results;
}

async function factResult(
  declared: DeclaredFact,
  goal: Goal,
  artifact: Artifact | null,
  ctx: CheckContext | undefined,
): Promise<{ ok: boolean; detail: string }> {
  const known = (await ctx?.external?.factById(declared.id)) ?? null;
  if (known === null) {
    return { ok: false, detail: `"${declared.id}" has no recorded source; a ground-fact goal must look it up before its value is used` };
  }
  const { fact, standing } = known;
  if (standing === 'changed') {
    return { ok: false, detail: `the source of "${declared.id}" (${fact.source.url}) no longer says what was cited; it must be looked up again` };
  }
  return (await productCarries(fact.value, goal, artifact, ctx?.sandboxRoot))
    ? { ok: true, detail: `"${declared.id}" is ${fact.value}, cited to ${fact.source.url}` }
    : { ok: false, detail: `"${declared.id}" is on record as ${fact.value} (${fact.source.url}), but no in-scope file contains that value` };
}

/** Whether the goal's files carry the value: what it delivered first, then the rest of its scope. */
async function productCarries(
  value: string,
  goal: Goal,
  artifact: Artifact | null,
  root: string | undefined,
): Promise<boolean> {
  if ((artifact?.files ?? []).some((file) => carriesValue(file.content, value))) return true;
  if (root === undefined) return false;
  for (const path of filesInScope(root, goal.scope)) {
    const text = await smallTextFile(join(root, path));
    if (text !== null && carriesValue(text, value)) return true;
  }
  return false;
}

function filesInScope(root: string, scope: string[]): string[] {
  try {
    const args = ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...scope];
    return execFileSync('git', args, { stdio: 'pipe', encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0')
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function smallTextFile(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size <= MAX_SEARCHED_BYTES ? await readFile(path, 'utf-8') : null;
  } catch {
    return null;
  }
}

async function digestOf(path: string): Promise<string | null> {
  try {
    return createHash('sha256').update(await readFile(path)).digest('hex');
  } catch {
    return null;
  }
}

function summarize(results: NeedResult[], noun: string): { ok: boolean; detail: string } {
  if (results.length === 0) return { ok: true, detail: `No ${noun} to check.` };
  const failed = results.filter((result) => !result.ok);
  return failed.length === 0
    ? { ok: true, detail: `${results.length} ${noun}(s) verified.` }
    : { ok: false, detail: `${noun}(s) not satisfied: ${failed.map((result) => result.detail).join('; ')}` };
}
