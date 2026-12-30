/**
 * A small library of deterministic checks (DeterministicCheck implementations).
 * These run before any judge; their outcome is a function of the goal and
 * artifact alone. No check in this file reads the judge-bar field on a goal
 * (constitution rule 5: deterministic gates are always applied in full).
 */

import { isAbsolute, normalize } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import type { DeterministicCheck, CheckContext } from '../contract/goal-type.js';
import type { Goal } from '../contract/goal.js';
import type { Artifact } from '../contract/report.js';
import { uncommittedPaths } from './changed-paths.js';
import { isUnmodifiedDownload } from './declared-needs-checks.js';
import { locateForRead } from './worktree-path.js';

// ---------------------------------------------------------------------------
// Scope containment predicate — single definition used by filesWithinScope here
// and re-exported for diffWithinScope in engine/worktree.ts (via engine/tools.ts).
// ---------------------------------------------------------------------------

/**
 * Check whether a relative path falls within at least one of the declared
 * scope prefixes, using normalize + boundary-suffix matching.
 *
 * Empty scope means "no scope declared: allow all".
 */
export function isInScope(rawPath: string, scope: string[]): boolean {
  if (scope.length === 0) return true;
  const normalized = normalize(rawPath);
  return scope.some((prefix) => {
    const ns = normalize(prefix);
    const boundary = ns.endsWith('/') ? ns : ns + '/';
    return normalized === ns || normalized.startsWith(boundary);
  });
}

/** Human phrase per empty-artifact diagnosis reason. */
const EMPTY_CAUSE: Record<NonNullable<Artifact['emptyDiagnosis']>['reason'], string> = {
  truncated: 'the provider cut the output off at the token limit (truncation)',
  refusal: 'the model refused to produce the content',
  'parse-drop': 'the model returned content that post-processing dropped to nothing (parse-drop)',
  'empty-response': 'the provider returned no content at all (empty response)',
};

/**
 * Render the producer's empty-artifact diagnosis into a STABLE detail suffix: the
 * cause phrase only, no raw sample. This becomes part of the finding title and
 * thus the deterministic failure signature, so it must be stable — two empty
 * attempts with different raw samples must still share a signature to be detected
 * as isomorphic. The variable raw sample is carried to the block brief separately
 * (see engine/attempt/failure.ts), not here. Empty when there is no diagnosis.
 */
function emptyDiagnosisDetail(artifact: Artifact): string {
  const diagnosis = artifact.emptyDiagnosis;
  if (diagnosis === undefined) return '';
  return (
    ` Diagnosis: ${EMPTY_CAUSE[diagnosis.reason]}, and a targeted re-ask plus a ` +
    `mid-tier fallback did not recover content.`
  );
}

/** Human phrase for an empty-artifact diagnosis reason, for the block brief. */
export function emptyDiagnosisCause(reason: NonNullable<Artifact['emptyDiagnosis']>['reason']): string {
  return EMPTY_CAUSE[reason];
}

/**
 * Pass when the artifact is non-null and non-empty — either it has at least
 * one file, or its text body is a non-empty string.
 */
export const artifactPresent: DeterministicCheck = {
  name: 'artifact-present',
  async run(goal: Goal, artifact: Artifact | null, ctx?: CheckContext): Promise<{ ok: boolean; detail: string }> {
    // A leaf can deliver in two ways: by RETURNING an artifact, or by WRITING files
    // to the worktree via tool calls (write_file). For a tool-driven implement leaf
    // the deliverable IS the file writes — its returned text artifact is often
    // empty. So before rejecting an empty/absent artifact, check whether the leaf
    // actually changed the worktree within its scope. (Surfaced by build run
    // live-self-bd479522: the file_issue implement leaf wrote 14 files via tools but
    // emitted empty text, failed artifact-present, blocked, and its sound code was
    // not collected.)
    const { wroteToWorktree, unreadable } =
      ctx?.sandboxRoot === undefined
        ? { wroteToWorktree: false, unreadable: '' }
        : writtenWithinScope(ctx.sandboxRoot, goal.scope);

    if (artifact === null) {
      if (wroteToWorktree) {
        return { ok: true, detail: 'No returned artifact, but the leaf wrote files within scope.' };
      }
      return { ok: false, detail: 'No artifact was produced.' + unreadable };
    }
    if (artifact.kind === 'files') {
      const files = artifact.files ?? [];
      if (files.length === 0) {
        if (wroteToWorktree) {
          return { ok: true, detail: 'Empty files artifact, but the leaf wrote files within scope.' };
        }
        return {
          ok: false,
          detail: 'Artifact has kind "files" but no files were provided.' + emptyDiagnosisDetail(artifact) + unreadable,
        };
      }
      return { ok: true, detail: `Artifact contains ${files.length} file(s).` };
    }
    // kind === 'text'
    const text = artifact.text ?? '';
    if (text.length === 0) {
      if (wroteToWorktree) {
        return { ok: true, detail: 'Empty text artifact, but the leaf wrote files within scope.' };
      }
      return {
        ok: false,
        detail: 'Artifact has kind "text" but the text body is empty.' + emptyDiagnosisDetail(artifact) + unreadable,
      };
    }
    return { ok: true, detail: 'Artifact contains a non-empty text body.' };
  },
};

/** Whether the leaf left a change within `scope` in the worktree, or a sentence saying that git could not tell. */
function writtenWithinScope(root: string, scope: string[]): { wroteToWorktree: boolean; unreadable: string } {
  try {
    return { wroteToWorktree: uncommittedPaths(root).some((path) => isInScope(path, scope)), unreadable: '' };
  } catch {
    return { wroteToWorktree: false, unreadable: ' Git could not say whether the leaf wrote files to the worktree.' };
  }
}

/**
 * Pass when every file in the artifact starts with at least one of the goal's
 * scope prefixes. This enforces the diff ⊆ scope invariant deterministically.
 */
export const filesWithinScope: DeterministicCheck = {
  name: 'files-within-scope',
  async run(goal: Goal, artifact: Artifact | null): Promise<{ ok: boolean; detail: string }> {
    if (artifact === null || artifact.kind !== 'files') {
      return { ok: true, detail: 'No files to check against scope.' };
    }
    const files = artifact.files ?? [];
    if (files.length === 0) {
      return { ok: true, detail: 'No files to check against scope.' };
    }
    const outOfScope = files.filter((f) => {
      // Reject absolute paths outright.
      if (isAbsolute(f.path)) return true;
      // Reject any path that escapes its directory via ..
      if (normalize(f.path).startsWith('..')) return true;
      return !isInScope(f.path, goal.scope);
    });
    if (outOfScope.length > 0) {
      const paths = outOfScope.map((f) => f.path).join(', ');
      return {
        ok: false,
        detail: `File(s) outside declared scope: ${paths}`,
      };
    }
    return { ok: true, detail: `All ${files.length} file(s) are within scope.` };
  },
};

/**
 * Returns a check that passes when the named file in the artifact contains the
 * given needle string. If the file is absent the check fails.
 */
export function fileContains(path: string, needle: string): DeterministicCheck {
  return {
    name: `file-contains:${path}:${needle}`,
    async run(_goal: Goal, artifact: Artifact | null): Promise<{ ok: boolean; detail: string }> {
      if (artifact === null || artifact.kind !== 'files') {
        return { ok: false, detail: `Cannot check: artifact is not a file set.` };
      }
      const files = artifact.files ?? [];
      const target = files.find((f) => f.path === path);
      if (target === undefined) {
        return { ok: false, detail: `File "${path}" not found in artifact.` };
      }
      if (target.content.includes(needle)) {
        return { ok: true, detail: `File "${path}" contains "${needle}".` };
      }
      return { ok: false, detail: `File "${path}" does not contain "${needle}".` };
    },
  };
}

/**
 * Worktree-aware file criterion (ADR-031 §4.3): a milestone round's `{file}`
 * acceptance checks assess the SANDBOX WORKTREE — where write_file lands,
 * including work salvaged from earlier attempts — not the emitted artifact's
 * file list. An artifact-only check silently fails real, delivered files that
 * no attempt happened to re-emit (observed: live-tail commission run,
 * 2026-07-01 — the implementation sat in the worktree while acceptance
 * reported "not found in artifact"). Without a sandbox in the context this
 * falls back to {@link fileContains}, so artifact-only callers keep their
 * behavior.
 */
export function sandboxFileContains(path: string, needle: string): DeterministicCheck {
  const artifactCheck = fileContains(path, needle);
  return {
    name: `sandbox-file-contains:${path}:${needle}`,
    async run(
      goal: Goal,
      artifact: Artifact | null,
      ctx?: CheckContext,
    ): Promise<{ ok: boolean; detail: string }> {
      if (ctx?.sandboxRoot === undefined) return artifactCheck.run(goal, artifact, ctx);
      const located = locateForRead(ctx.sandboxRoot, path);
      if (!located.ok) {
        return { ok: false, detail: `File path "${path}" must be a repo-relative path that stays in the repo.` };
      }
      let content: string;
      try {
        content = await readFile(located.full, 'utf8');
      } catch {
        // A bare existence check (empty needle) tolerates a DIRECTORY target —
        // criteria routinely assert "docs/iterations/ exists" (run 18).
        if (needle.length === 0) {
          try {
            const st = await stat(located.full);
            if (st.isDirectory()) {
              return { ok: true, detail: `Directory "${path}" exists in the worktree.` };
            }
          } catch {
            // fall through to the not-found failure
          }
        }
        return { ok: false, detail: `File "${path}" not found in the worktree.` };
      }
      if (content.includes(needle)) {
        const what = needle.length === 0 ? 'exists in the worktree' : `contains "${needle}"`;
        return { ok: true, detail: `File "${path}" ${what}.` };
      }
      return { ok: false, detail: `File "${path}" does not contain "${needle}".` };
    },
  };
}

/**
 * Returns a check that runs a repo-declared script by name via the
 * CheckContext's runScript function and gates on the exit status.
 *
 * Absent ctx (or absent ctx.runScript) → always fails with "no exec context".
 * This is a deliberate fail-safe: a missing context is a configuration error,
 * never a silent pass.
 */
export function runScriptCheck(scriptName: string): DeterministicCheck {
  return {
    name: `run-script:${scriptName}`,
    async run(
      _goal: Goal,
      _artifact: Artifact | null,
      ctx?: CheckContext,
    ): Promise<{ ok: boolean; detail: string }> {
      if (ctx?.runScript === undefined) {
        return { ok: false, detail: 'no exec context' };
      }
      const result = await ctx.runScript(scriptName);
      if (!result.ok) {
        const reason = result.timedOut
          ? 'timed out'
          : result.exitStatus === null
            ? 'error'
            : `exit ${result.exitStatus}`;
        return {
          ok: false,
          detail: `Script "${scriptName}" failed (${reason}): ${result.output}`,
        };
      }
      return {
        ok: true,
        detail: `Script "${scriptName}" passed (exit 0).`,
      };
    },
  };
}

/**
 * The deterministic floor for a runtime/visual criterion (ADR-042): run the named
 * capture and pass ONLY if it produced non-empty output. This is the exact
 * analogue of `fileContains` failing on a missing file — a broken capture (the
 * app did not start, the render produced nothing, the endpoint was unreachable)
 * fails deterministically, before any judge runs. A capture that succeeds is not
 * yet "correct" — the judge rules on whether the captured output meets the claim —
 * but a capture that failed can never pass, whatever the judge thinks.
 *
 * Fail-safe when `ctx.runCapture` is absent (any goal that declares no captures):
 * a `{ capture }` criterion cannot arise without declared captures, so this is a
 * defensive floor, matching `runScriptCheck`'s "no exec context" posture.
 */
export function captureSucceeded(captureName: string): DeterministicCheck {
  return {
    name: `capture:${captureName}`,
    async run(
      _goal: Goal,
      _artifact: Artifact | null,
      ctx?: CheckContext,
    ): Promise<{ ok: boolean; detail: string }> {
      if (ctx?.runCapture === undefined) {
        return { ok: false, detail: 'no capture context' };
      }
      const result = await ctx.runCapture(captureName);
      if (!result.ok) {
        return {
          ok: false,
          detail: `Capture "${captureName}" did not produce output: ${result.detail}`,
        };
      }
      return {
        ok: true,
        detail: `Capture "${captureName}" produced output${result.outputRef ? ` at ${result.outputRef}` : ''} (${result.durationMs}ms).`,
      };
    },
  };
}

/**
 * `criteriaWellFormed` — the deterministic floor under the milestone-loop ship
 * gate (ADR-032 §2.3). It parses the acceptance-criteria artifact and rejects
 * any criterion whose check is not a sandbox-runnable predicate. The
 * implementation lives in `acceptance-criteria.ts` (it shares that module's
 * parser); it is re-exported here, its spec-named home, so callers import the
 * deterministic floor from the checks library alongside the other checks.
 */
export { criteriaWellFormed } from './acceptance-criteria.js';

/**
 * Patterns that identify factory-process references in code comments.
 * These are skeleton-level approximations; exact comment parsing is not required.
 */
export const PROCESS_REFERENCE_PATTERNS: readonly RegExp[] = [
  /F-[0-9]/,
  /build plan/i,
  /per the (?:plan|spec)/i,
];

/**
 * Pass when no file content in the artifact contains factory-process references
 * in what look like code comments. Scans the full content of each file.
 * Timeless artifacts carry no factory bookkeeping inside them.
 */
export const processClean: DeterministicCheck = {
  name: 'process-clean',
  async run(_goal: Goal, artifact: Artifact | null, ctx?: CheckContext): Promise<{ ok: boolean; detail: string }> {
    if (artifact === null || artifact.kind !== 'files') {
      return { ok: true, detail: 'No files to scan for process references.' };
    }
    const files = artifact.files ?? [];
    for (const file of files) {
      if (await isUnmodifiedDownload(file.path, ctx?.sandboxRoot, ctx?.external)) continue;
      for (const pattern of PROCESS_REFERENCE_PATTERNS) {
        if (pattern.test(file.content)) {
          return {
            ok: false,
            detail: `File "${file.path}" contains a process reference matching ${pattern}.`,
          };
        }
      }
    }
    return { ok: true, detail: `Scanned ${files.length} file(s); no process references found.` };
  },
};
