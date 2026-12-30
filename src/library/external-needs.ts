/**
 * Shape validation for declared external needs, wherever they arrive from: a
 * commission body, or the spec a decomposer wrote for a child. Everything
 * downstream — the allow-list, the download, the digest check, the minted
 * lookups — trusts what passes here.
 */

import { isAbsolute, normalize } from 'node:path';
import type { InputValidator } from '../contract/goal-type.js';
import {
  SPEC_ASSETS,
  SPEC_FACTS,
  type DeclaredAsset,
  type DeclaredFact,
  type ExternalNeeds,
} from '../contract/external-needs.js';
import { structuredSpecInput } from './input-contracts.js';
import { urlCredential } from './url-credentials.js';

const FACT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const HOST = /^(?=.{1,253}(:\d+)?$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/;

/** The first problem in a commission's `external` field, or null. */
export function externalNeedsProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'external must be an object with hosts, assets and/or facts';
  const unknownKey = Object.keys(value).find((key) => !['hosts', 'assets', 'facts'].includes(key));
  if (unknownKey !== undefined) return `external has an unknown field "${unknownKey}"`;
  return (
    listProblem(value['hosts'], 'external.hosts', hostProblem) ??
    listProblem(value['assets'], 'external.assets', assetProblem) ??
    listProblem(value['facts'], 'external.facts', factProblem) ??
    duplicateProblem(value as ExternalNeeds)
  );
}

/**
 * Input contract for a goal type that may carry declared needs on its spec: the
 * ordinary structured spec, with the two lists well-formed when present.
 */
export const specWithExternalNeeds: InputValidator = (spec) => {
  const structured = structuredSpecInput(spec);
  if (structured !== null) return structured;
  const fields = spec as Record<string, unknown>;
  return (
    listProblem(fields[SPEC_ASSETS], SPEC_ASSETS, assetProblem) ??
    listProblem(fields[SPEC_FACTS], SPEC_FACTS, factProblem)
  );
};

/** As {@link specWithExternalNeeds}, for a type that uses outside values but cannot download files. */
export const specWithExternalFacts: InputValidator = (spec) =>
  specWithExternalNeeds(spec) ??
  (declaredAssets(spec).length > 0
    ? `${SPEC_ASSETS} belongs on the implement child that downloads the file; this type cannot`
    : null);

/** The first problem in one declared fact, or null. */
export function factProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'must be an object { id, question }';
  if (typeof value['id'] !== 'string' || !FACT_ID.test(value['id'])) return 'needs a kebab-case "id"';
  if (typeof value['question'] !== 'string' || value['question'].trim().length === 0) {
    return `"${value['id']}" needs a non-empty "question"`;
  }
  return listProblem(value['sources'], `"${value['id']}" sources`, httpsUrlProblem);
}

/** The files a goal's spec declares; empty when it declares none or is malformed. */
export function declaredAssets(spec: unknown): DeclaredAsset[] {
  return declaredList(spec, SPEC_ASSETS, assetProblem) as DeclaredAsset[];
}

/** The facts a goal's spec declares; empty when it declares none or is malformed. */
export function declaredFacts(spec: unknown): DeclaredFact[] {
  return declaredList(spec, SPEC_FACTS, factProblem) as DeclaredFact[];
}

function assetProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'must be an object { url, path, sha256? }';
  const url = httpsUrlProblem(value['url']);
  if (url !== null) return `url ${url}`;
  if (!isRepoPath(value['path'])) return '"path" must be a repo-relative, in-bounds file path';
  if (value['sha256'] !== undefined && (typeof value['sha256'] !== 'string' || !SHA256.test(value['sha256']))) {
    return `"${String(value['path'])}" sha256 must be 64 lower-case hex characters`;
  }
  return null;
}

function hostProblem(value: unknown): string | null {
  return typeof value === 'string' && HOST.test(value.toLowerCase())
    ? null
    : 'must be a plain host name such as "example.com" (no scheme, path or wildcard)';
}

function httpsUrlProblem(value: unknown): string | null {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null;
  if (url === null || url.protocol !== 'https:') return 'must be an https:// URL';
  const credential = urlCredential(url);
  return credential === null ? null : `must not carry ${credential}`;
}

function isRepoPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.endsWith('/')) return false;
  const normalized = normalize(value);
  return !isAbsolute(value) && normalized !== '.' && !normalized.startsWith('..');
}

function duplicateProblem(needs: ExternalNeeds): string | null {
  const path = firstDuplicate((needs.assets ?? []).map((asset) => normalize(asset.path)));
  if (path !== undefined) return `external.assets declares "${path}" twice`;
  const id = firstDuplicate((needs.facts ?? []).map((fact) => fact.id));
  return id !== undefined ? `external.facts declares "${id}" twice` : null;
}

function firstDuplicate(values: string[]): string | undefined {
  return values.find((value, index) => values.indexOf(value) !== index);
}

function listProblem(
  value: unknown,
  name: string,
  itemProblem: (item: unknown) => string | null,
): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return `${name} must be a list`;
  for (const [index, item] of value.entries()) {
    const problem = itemProblem(item);
    if (problem !== null) return `${name}[${index}] ${problem}`;
  }
  return null;
}

function declaredList(
  spec: unknown,
  key: string,
  itemProblem: (item: unknown) => string | null,
): unknown[] {
  if (!isRecord(spec)) return [];
  const value = spec[key];
  return Array.isArray(value) ? value.filter((item) => itemProblem(item) === null) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
