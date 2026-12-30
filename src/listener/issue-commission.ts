/**
 * Commissioning from the backlog: turn `docs/issues/<slug>.md` into the
 * CommissionInput every front door already accepts (ADR-034).
 *
 * The commission carries the issue's acceptance hint as constraints and the
 * issue itself as provenance, so delivery can move the issue along. An issue
 * that does not say enough to build from is refused here, naming everything it
 * lacks, before any tree exists to spend money.
 */

import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';

import type { CommissionInput } from '../contract/brief.js';
import type { Budget, Intent } from '../contract/goal.js';
import { isIssueSlug, issueProvenance } from '../library/issue-provenance.js';
import { readIssueSeed, type IssueSeed } from './issue-seed.js';

export interface IssueCommissionRequest {
  slug: string;
  /** The paths the work may touch. Overrides the issue's own `scope` field. */
  scope?: string[];
  spendCeilingUsd?: number;
  intent?: Intent;
}

export type IssueCommissionResult = { ok: true; input: CommissionInput } | { ok: false; message: string };

/** The advisory counts and wall clock a backlog item starts with; dollars are the hard bound (ADR-033). */
export const ISSUE_COMMISSION_BUDGET: Budget = {
  attempts: 3,
  tokens: 200_000,
  toolCalls: 200,
  wallClockMs: 1_800_000,
};

export async function commissionFromIssue(
  repoRoot: string,
  request: IssueCommissionRequest,
  opts: { newSuffix?: () => string } = {},
): Promise<IssueCommissionResult> {
  if (!isIssueSlug(request.slug)) {
    return refuse('an issue slug is letters, digits, and hyphens: the name of a file in docs/issues/ without ".md"');
  }

  const path = `docs/issues/${request.slug}.md`;
  let content: string;
  try {
    content = await readFile(join(repoRoot, path), 'utf-8');
  } catch {
    return refuse(`there is no issue at ${path}`);
  }

  const reading = readIssueSeed(request.slug, content);
  const scope = normalizeScope(request.scope ?? reading.scope);
  if (!reading.ok || !scope.ok) {
    const missing = [...(reading.ok ? [] : reading.missing), ...(scope.ok ? [] : [scope.missing])];
    return refuse(`${path} cannot be commissioned yet. Missing: ${missing.join('; ')}`);
  }
  if (reading.seed.status === 'fixed-pending-live-proof') {
    return refuse(`${path} is fixed-pending-live-proof: the work has landed, so there is nothing left to build`);
  }

  const suffix = (opts.newSuffix ?? (() => randomBytes(3).toString('hex')))();
  return {
    ok: true,
    input: {
      id: `issue-${request.slug}-${suffix}`,
      title: reading.seed.title,
      spec: specFrom(reading.seed),
      scope: scope.paths,
      budget: ISSUE_COMMISSION_BUDGET,
      ...(request.intent !== undefined ? { intent: request.intent } : {}),
      ...(request.spendCeilingUsd !== undefined ? { spendCeilingUsd: request.spendCeilingUsd } : {}),
    },
  };
}

function specFrom(seed: IssueSeed): { description: string; constraints: string[]; provenance: string } {
  const parts = [
    seed.problem,
    `Proposed direction (a hint, not a plan):\n${seed.proposedDirection}`,
    ...(seed.resolution !== undefined
      ? [`Already landed, and what remains. Build only what remains:\n${seed.resolution}`]
      : []),
  ];
  return {
    description: parts.join('\n\n'),
    constraints: seed.acceptance.map((criterion) => `Done when: ${criterion}`),
    provenance: issueProvenance(seed.slug),
  };
}

const NO_SCOPE = 'a scope (the paths the work may touch): add `scope: [src/area/, tests/area/]` to its frontmatter, or pass one';

type ScopeReading = { ok: true; paths: string[] } | { ok: false; missing: string };

/** Repo-relative prefixes only. An empty scope would mean the whole repo, so it is not a scope. */
function normalizeScope(entries: readonly string[]): ScopeReading {
  if (entries.length === 0) return { ok: false, missing: NO_SCOPE };
  const paths = entries.map((entry) => normalize(entry.trim()));
  const outside = entries.filter((_, i) => isAbsolute(paths[i]!) || /^\.\.?(\/|$)/.test(paths[i]!) || paths[i]!.includes('\\'));
  if (outside.length > 0) {
    return { ok: false, missing: `a scope inside the repository (these are not paths below its root: ${outside.map((p) => `"${p}"`).join(', ')})` };
  }
  return { ok: true, paths: [...new Set(paths)] };
}

function refuse(message: string): IssueCommissionResult {
  return { ok: false, message };
}
