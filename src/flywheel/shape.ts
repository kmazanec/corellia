/**
 * The shape of a goal: the key its splits are remembered under.
 *
 * Two jobs share a shape when the same kind of split could serve both. The shape
 * is read from structure alone, so it does not matter how a person worded the
 * title, what they called the spec's fields, or which directory the work is in:
 *
 *   1. The goal type, and the intent it is judged by.
 *   2. Whether the target repo has no project in it yet.
 *   3. What the scope covers: how wide it is, and which kinds of file.
 *   4. What the spec is made of: prose, a list of asks, structured fields.
 *
 * Every part comes from a fixed vocabulary, so a shape carries nothing from the
 * repo it was computed for. It is coarse on purpose: a bug fix and a feature in
 * the same single directory look alike here. That is why an unsigned pattern is
 * only evidence, and why the split eval runs on every split.
 */

import type { Goal } from '../contract/goal.js';
import { isTestCode } from '../library/file-kinds.js';

const KINDS = '(?:code|config|docs|schema|tests|ui)';
const VALUES = '(?:fields|list|text|value)';

/**
 * Every shape there can be, as a pattern source. Only the goal type is open, and
 * that is a name from the library. A shape is shared between owners, so whoever
 * stores one checks it against this rather than trusting where it came from.
 */
export const GOAL_SHAPE_SOURCE = [
  '[A-Za-z][\\w-]*',
  '(?:production|spike|characterization)(?::new-project)?',
  `(?:whole-repo|(?:(?:file|area|wide)-)?${KINDS}(?:\\+${KINDS})*)`,
  `(?:empty|bare-(?:nothing|list|value)|${VALUES}(?:\\+${VALUES})*)`,
].join(':');

export function specShape(goal: Goal, target: { emptyRepo?: boolean } = {}): string {
  return [
    goal.type,
    goal.intent,
    ...(target.emptyRepo === true ? ['new-project'] : []),
    scopeShape(goal.scope),
    specMakeup(goal.spec),
  ].join(':');
}

// ── scope ────────────────────────────────────────────────────────────────────

/** Kinds of product file: what the work is about, when the scope has any. */
const PRODUCT_KINDS = [
  ['schema', /(^|\/)(migrations?|schemas?|prisma)\/|\.(sql|prisma|proto|graphqls?|gql)$/i],
  ['ui', /(^|\/)(components?|pages|views|screens|styles?|public|ui)\/|\.(tsx|jsx|vue|svelte|css|scss|less|html)$/i],
] as const;
const DOCS = /(^|\/)docs?\/|\.(mdx?|rst|adoc|txt)$/i;
const CONFIG = /(^|\/)\.[^/]+(\/|$)|(^|\/)(Dockerfile|Makefile)\/?$|\.(json|ya?ml|toml|ini|cfg|lock)$/i;

type PlaceKind = 'tests' | 'docs' | 'config' | 'code' | (typeof PRODUCT_KINDS)[number][0];

interface Place {
  /** The path down to its first glob, without a trailing slash; empty for the repo root. */
  path: string;
  isFile: boolean;
  kind: PlaceKind;
}

/**
 * How wide the scope is and what it covers, e.g. `area-code` or `wide-code+docs`.
 * Tests and config that come along with product files are left out: they are part
 * of nearly every change, and whether a person listed them says nothing about the job.
 */
function scopeShape(scope: readonly string[]): string {
  const places = scope.map(placeOf);
  if (places.length === 0 || places.some((place) => place.path === '' && place.kind === 'code')) return 'whole-repo';

  const kinds = new Set(places.map((place) => place.kind));
  const product = places.filter((place) => !['tests', 'docs', 'config'].includes(place.kind));
  if (product.length === 0) return [...kinds].sort().join('+');

  const covered = [...kinds].filter((kind) => kind !== 'tests' && kind !== 'config').sort();
  return `${breadth(product)}-${covered.join('+')}`;
}

function placeOf(entry: string): Place {
  const segments = entry.trim().split('/').filter((segment) => segment !== '' && segment !== '.');
  const firstGlob = segments.findIndex((segment) => segment.includes('*'));
  const namesFiles = !entry.trim().endsWith('/') && /[^.]\.[^/.]+$/.test(segments.at(-1) ?? '');
  return {
    path: (firstGlob === -1 ? segments : segments.slice(0, firstGlob)).join('/'),
    isFile: namesFiles && firstGlob === -1,
    kind: kindOf(namesFiles ? segments.join('/') : `${segments.join('/')}/`),
  };
}

function kindOf(path: string): PlaceKind {
  if (isTestCode(path)) return 'tests';
  if (DOCS.test(path)) return 'docs';
  const product = PRODUCT_KINDS.find(([, pattern]) => pattern.test(path));
  if (product !== undefined) return product[0];
  return CONFIG.test(path) ? 'config' : 'code';
}

/** One file, one directory, or more. A top-level directory holds many areas, so it is wide. */
function breadth(places: readonly Place[]): 'file' | 'area' | 'wide' {
  const [first] = places;
  if (places.length === 1 && first !== undefined) {
    if (first.isFile) return 'file';
    return first.path.includes('/') ? 'area' : 'wide';
  }
  const directories = new Set(places.map(({ path, isFile }) => (isFile ? path.replace(/\/?[^/]*$/, '') : path)));
  return directories.size === 1 ? 'area' : 'wide';
}

// ── spec ─────────────────────────────────────────────────────────────────────

/**
 * The kinds of value the spec holds. Prose counts the same whether it is the whole
 * spec or one field of it; any other bare value is marked, since it has no fields.
 */
function specMakeup(spec: unknown): string {
  if (typeof spec === 'string') return 'text';
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return `bare-${valueKind(spec)}`;
  const kinds = new Set(Object.values(spec).map(valueKind));
  kinds.delete('nothing');
  return kinds.size === 0 ? 'empty' : [...kinds].sort().join('+');
}

function valueKind(value: unknown): string {
  if (value === null || value === undefined) return 'nothing';
  if (Array.isArray(value)) return 'list';
  switch (typeof value) {
    case 'string':
      return 'text';
    case 'object':
      return 'fields';
    default:
      return 'value';
  }
}
