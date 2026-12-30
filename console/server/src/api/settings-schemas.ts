/**
 * The shapes of what an org settles about itself: its model keys and its repos
 * (ADR-054). As in `schemas.ts`, each is the route's validator, its OpenAPI
 * component, and the web client's type.
 *
 * Declared scripts and captures decide what a worker runs, so nothing is taken
 * here that the factory would refuse later: the script map goes through the
 * factory's own check, and each capture member is bounded.
 */

import { z } from '@hono/zod-openapi';

import { declaredScriptsProblem } from '../factory.js';
import { RepoPermission, RepoStatus } from './schemas.js';

// ── Model keys ──────────────────────────────────────────────────────────────

const LABEL_MAX = 60;
/** Nothing a database or a terminal takes amiss. */
const PRINTABLE = /^[^\x00-\x1f\x7f]*$/;

export const ModelProvider = z.enum(['openrouter', 'anthropic']).openapi('ModelProvider');

/** A key without its value: no response carries more than its last four characters. */
export const ModelKey = z
  .object({
    provider: ModelProvider,
    label: z.string().nullable(),
    last4: z.string(),
    setBy: z.string().openapi({ description: 'The GitHub login that saved it' }),
    setAt: z.number().int(),
    status: z.enum(['valid', 'invalid', 'out-of-credit', 'forbidden']).openapi({ description: 'What the provider last said of it' }),
    checkedAt: z.number().int().openapi({ description: 'When the provider was last asked' }),
  })
  .openapi('ModelKey');

export const ModelKeys = z
  .object({
    keys: z.array(ModelKey),
    houseKeyAllowed: z.boolean().openapi({ description: "Whether a factory admin lets the org's jobs run on the operator's key. An org with a key of its own never does" }),
  })
  .openapi('ModelKeys');

/** Messages here never repeat what was sent, which may be most of a key. */
export const SetModelKeyRequest = z
  .object({
    key: z
      .string('an API key is required')
      .trim()
      .max(512, 'this is longer than any API key')
      .regex(/^[\x21-\x7e]{20,}$/, 'this does not look like an API key'),
    label: z.string().trim().min(1).max(LABEL_MAX, `at most ${LABEL_MAX} characters`).regex(PRINTABLE, 'must be one line of text').optional().openapi({ description: 'What to call it, for people' }),
  })
  .refine(({ key, label }) => label?.includes(key) !== true, { path: ['label'], message: 'the label must not contain the key' })
  .openapi('SetModelKeyRequest');

export const HouseKeyRequest = z.object({ allowed: z.boolean() }).openapi('HouseKeyRequest');

// ── Repos ───────────────────────────────────────────────────────────────────

const DECLARATIONS_MAX = 50;
const TIMEOUT_MAX_MS = 30 * 60_000;

/** One sent map of names, no larger than a person would write. */
const smallMap = <V extends z.ZodType>(value: V) =>
  z.record(z.string().max(100).regex(PRINTABLE), value).refine((map) => Object.keys(map).length <= DECLARATIONS_MAX, `at most ${DECLARATIONS_MAX} entries`);

export const DeclaredScripts = smallMap(z.string().max(300))
  .superRefine((scripts, ctx) => {
    const problem = declaredScriptsProblem(scripts);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
  })
  .openapi('DeclaredScripts', {
    description: 'Scripts a job may run, by name: `npm-script:<name>`, `make:<target>`, or a repo-relative file. A worker executes these',
    example: { test: 'npm-script:test' },
  });

const scriptName = z.string().min(1).max(100).regex(PRINTABLE).openapi({ description: 'The name of a declared script' });
const repoPath = z.string().max(300).regex(/^[^\x00-\x1f\x7f]+$/, 'must be a repo-relative path');
const urlPath = z.string().max(500).regex(/^\/[\x21-\x7e]*$/, 'must be a path starting with /');
const port = z.number().int().min(1).max(65_535);
const timeoutMs = z.number().int().positive().max(TIMEOUT_MAX_MS).optional();

const CaptureDef = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('render-document'), file: repoPath, renderScript: scriptName, outputPath: repoPath, timeoutMs }),
  z.strictObject({
    kind: z.literal('screenshot-ui'),
    startScript: scriptName.optional(),
    screenshotMode: z.enum(['script', 'built-in']).optional(),
    staticDir: repoPath.optional(),
    port: port.optional(),
    route: urlPath,
    outputPath: repoPath,
    waitForMs: z.number().int().min(0).max(TIMEOUT_MAX_MS).optional(),
    timeoutMs,
  }),
  z.strictObject({
    kind: z.literal('drive-endpoint'),
    startScript: scriptName,
    port,
    method: z.enum(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']),
    path: urlPath,
    outputPath: repoPath,
    timeoutMs,
  }),
]);

export const DeclaredCaptures = smallMap(CaptureDef).openapi('DeclaredCaptures', {
  description: "What a job may capture as evidence, by name. Each runs one of the repo's declared scripts, or the built-in browser",
});

/** Git's own rules for a branch name, less the characters no one uses. */
const branchName = z
  .string()
  .max(200)
  .regex(/^(?![-/.])(?!.*(?:\.\.|\/\/|\/\.|@\{|\.lock(?:\/|$)))[A-Za-z0-9._/@+#-]+(?<![/.])$/, 'not a branch name');

export const ConfigureRepoRequest = z
  .strictObject({
    defaultBranch: branchName.nullable().openapi({ description: 'The branch work starts from; null follows the default branch on GitHub' }),
    ceilingUsd: z.number().positive().max(1000).nullable().openapi({ description: "The most one job may spend; null for the factory's default" }),
    declaredScripts: DeclaredScripts.openapi({ description: 'Replaces every declared script' }),
    declaredCaptures: DeclaredCaptures.openapi({ description: 'Replaces every declared capture' }),
    followPullRequests: z.boolean().openapi({ description: 'Whether the factory answers reviews and fixes failing checks on the pull requests it opens here. How they end is recorded either way' }),
  })
  .partial()
  .openapi('ConfigureRepoRequest');

export const EnableRepoRequest = z.object({ repo: z.string().min(1).max(201).openapi({ description: '`owner/name` on GitHub' }) }).openapi('EnableRepoRequest');

export const AvailableRepo = z
  .object({ repo: z.string(), orgId: z.string(), permission: RepoPermission })
  .openapi('AvailableRepo');

export const RegisteredRepo = z
  .object({
    slug: z.string(),
    orgId: z.string(),
    status: RepoStatus,
    enabledBy: z.string(),
    defaultBranch: z.string(),
    defaultBranchPinned: z.boolean().openapi({ description: 'Chosen by an admin here, so changes on GitHub are not followed' }),
    ceilingUsd: z.number().nullable(),
    stack: z.object({ language: z.string().nullable() }).nullable(),
    stackWarning: z.string().nullable().openapi({ description: 'Why the workers may not be able to run its scripts' }),
    declaredScripts: DeclaredScripts,
    declaredCaptures: DeclaredCaptures,
    followPullRequests: z.boolean(),
    configuredBy: z.string().nullable(),
    configuredAt: z.number().int().nullable(),
    lastSyncedAt: z.number().int().nullable(),
    lastError: z.string().nullable(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .openapi('RegisteredRepo');
