/**
 * Moves a stale `{ file, anchor }` probe to the name the implementation chose
 * (ADR-062). The claim never changes. An amendment is proposed only on evidence read
 * from git, source text, and this round's script results, and it takes effect only if
 * the acceptance judge passes the round with the proposal in front of it.
 *
 * What keeps this from weakening a criterion:
 *   - A name the commission or the claim states is a requirement, so it never moves.
 *   - A name the file had at the base, or that the tree exports elsewhere, was not a
 *     guess, so it never moves.
 *   - The new probe must have been false at the base and be true because of this tree,
 *     exactly like the old one was meant to be.
 *   - The new name must be an export this tree added, used by a test this tree touched,
 *     with every script criterion passing, one of them a test script.
 *   - It must share a word with the claim or the old name, and be the only best match.
 *   - Each criterion moves at most once per run.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Goal } from '../../contract/goal.js';
import type { ReviewManifest } from '../../contract/review.js';
import type { AcceptanceCriterion } from '../../library/acceptance-criteria.js';
import { goalText } from '../../library/anchor-grounding.js';
import { isJsSource, isTestFile } from '../../library/file-kinds.js';
import { readGit } from '../../library/git-snapshot.js';
import { jsViews } from '../../library/js-source.js';
import { testCases } from '../../library/test-cases.js';
import { wordsOf } from '../../library/words.js';
import { buildReviewManifest } from '../review-manifest.js';

export interface AnchorAmendment {
  criterionId: string;
  from: string;
  to: string;
  evidence: string;
}

/** What one milestone run needs to amend probes: its worktree, and what it has moved. */
export interface AnchorAmendmentState {
  worktree: { root: string; baseSha: string };
  /** The amended anchor by criterion id. */
  moved: Map<string, string>;
}

/** The criteria with every accepted amendment applied to its probe. */
export function withMovedAnchors(
  criteria: AcceptanceCriterion[],
  moved: ReadonlyMap<string, string>,
): AcceptanceCriterion[] {
  return criteria.map((criterion) => {
    const anchor = moved.get(criterion.id);
    return anchor === undefined || !('file' in criterion.check)
      ? criterion
      : { ...criterion, check: { file: criterion.check.file, anchor } };
  });
}

/** Amendments this round's evidence supports. Usually none. */
export function proposeAnchorAmendments(params: {
  goal: Goal;
  criteria: AcceptanceCriterion[];
  checkResults: { id: string; ok: boolean }[];
  state: AnchorAmendmentState;
}): AnchorAmendment[] {
  const { goal, criteria, state } = params;
  const passed = new Set(params.checkResults.filter((result) => result.ok).map((result) => result.id));
  const stale = criteria.filter(
    (criterion) => !passed.has(criterion.id) && !state.moved.has(criterion.id) && isGuessedName(criterion, goal),
  );
  if (stale.length === 0) return [];
  const testScript = passingTestScript(criteria, passed);
  if (testScript === null) return [];

  const manifest = buildReviewManifest({ worktree: state.worktree, scope: goal.scope });
  const exercised = exercisedExports(manifest, state.worktree.root);
  return stale.flatMap((criterion) => {
    const amendment = amendmentFor(criterion, manifest, exercised, state.worktree);
    return amendment === null
      ? []
      : [{ ...amendment, evidence: `${amendment.evidence}; script "${testScript}" passed` }];
  });
}

/** An added export and one place a test that this tree touched uses it. */
interface ExercisedExport {
  name: string;
  path: string;
  line: number;
  test: { path: string; line: number };
}

function amendmentFor(
  criterion: AcceptanceCriterion,
  manifest: ReviewManifest,
  exercised: ExercisedExport[],
  worktree: { root: string; baseSha: string },
): AnchorAmendment | null {
  const { file, anchor: from } = criterion.check as { file: string; anchor: string };
  const status = manifest.files.find((changed) => changed.path === file)?.status;
  if (status !== 'added' && status !== 'modified') return null;
  const before = status === 'added' ? '' : readGit(worktree.root, ['show', `${worktree.baseSha}:${file}`]);
  const builtElsewhere = manifest.symbols.some((delta) => delta.added.includes(from));
  if (before.includes(from) || builtElsewhere) return null;

  const topic = new Set([...topicWords(criterion.claim), ...topicWords(from)]);
  const ranked = exercised
    .filter((candidate) => (isTestFile(file) ? candidate.test.path === file : candidate.path === file))
    .filter((candidate) => !before.includes(candidate.name))
    // Several tests may use one export. That is one candidate, not a tie.
    .filter((candidate, index, all) => all.findIndex((other) => other.name === candidate.name) === index)
    .map((candidate) => ({ candidate, shared: topicWords(candidate.name).filter((word) => topic.has(word)).length }))
    .filter(({ shared }) => shared > 0)
    .sort((a, b) => b.shared - a.shared);
  const [best, runnerUp] = ranked;
  if (best === undefined || best.shared === runnerUp?.shared) return null;

  const { name, path, line, test } = best.candidate;
  return {
    criterionId: criterion.id,
    from,
    to: name,
    evidence: `${path}:${line} exports "${name}", new in this tree; ${test.path}:${test.line} uses it`,
  };
}

/** Whether the anchor is a code name that neither the commission nor the claim states. */
function isGuessedName(criterion: AcceptanceCriterion, goal: Goal): boolean {
  if (!('file' in criterion.check)) return false;
  const { anchor } = criterion.check;
  if (anchor === undefined || !/^[A-Za-z_$][\w$]*$/.test(anchor)) return false;
  return !`${goalText(goal)}\n${criterion.claim}`.toLowerCase().includes(anchor.toLowerCase());
}

/** The passing test script, or null when none passed or any script criterion failed. */
function passingTestScript(criteria: AcceptanceCriterion[], passed: ReadonlySet<string>): string | null {
  const executed = criteria.filter((criterion) => !('file' in criterion.check));
  if (!executed.every((criterion) => passed.has(criterion.id))) return null;
  for (const { check } of executed) {
    if ('script' in check && wordsOf(check.script).some((word) => /^tests?$/.test(word))) return check.script;
  }
  return null;
}

function exercisedExports(manifest: ReviewManifest, root: string): ExercisedExport[] {
  const read = (path: string): string => readFileSync(join(root, path), 'utf-8');
  const tests = manifest.tests.files
    .filter((path) => isJsSource(path) && existsSync(join(root, path)))
    .filter((path) => (testCases(path, read(path)) ?? []).length > 0)
    .map((path) => ({ path, skeleton: jsViews(read(path)).skeleton }));

  return manifest.symbols.flatMap(({ path, added }) => {
    if (added.length === 0) return [];
    const { skeleton } = jsViews(read(path));
    return added.flatMap((name) => {
      if (!/^[\w$]+$/.test(name) || name === 'default') return [];
      return tests.flatMap((test) => {
        const line = lineUsing(test.skeleton, name);
        return line === null ? [] : [{ name, path, line: lineUsing(skeleton, name) ?? 1, test: { path: test.path, line } }];
      });
    });
  });
}

/** The first line outside comments and strings that uses `name`, not counting imports. */
function lineUsing(skeleton: string, name: string): number | null {
  const word = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`);
  const body = skeleton.replace(/^import\b(?:(?!\nimport\b)[^;])*?\bfrom\b/gm, (statement) => statement.replace(/[^\n]/g, ' '));
  const index = body.split('\n').findIndex((line) => word.test(line));
  return index === -1 ? null : index + 1;
}

/** Words too common in code to show that two names are about the same thing. */
const GENERIC = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'can', 'has', 'new', 'all', 'any', 'not', 'when', 'into',
  'get', 'set', 'add', 'run', 'use', 'make', 'create', 'build', 'load', 'read', 'write', 'handle', 'process', 'update',
  'file', 'data', 'value', 'result', 'type', 'name', 'item', 'list', 'option', 'config', 'util', 'helper', 'default',
  'test', 'function', 'module', 'class', 'export', 'implement', 'support', 'behavior', 'behaviour', 'feature', 'cover',
].map(stem));

function topicWords(text: string): string[] {
  return [...new Set(wordsOf(text).filter((word) => word.length >= 3).map(stem))].filter((word) => !GENERIC.has(word));
}

/** `stores`, `store`, and `storing` are one topic. */
function stem(word: string): string {
  return word.replace(/(?<=\w{3})(?:ing|ed|es|s)$/, '').replace(/(?<=\w{3})e$/, '');
}
