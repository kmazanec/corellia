/**
 * Which knowledge artifacts a merge puts out of date.
 *
 * Only artifacts that exist are considered: knowledge nobody has needed yet is
 * learned when a goal needs it, never on speculation (DESIGN.md "Freshness"). An
 * existing one drifts when a merged path is one it points at, or is of a kind
 * that decides its category whatever it points at: a manifest for `stack`, a
 * lint config for `conventions`.
 */

import type { KnowledgeArtifact, KnowledgeCategory } from '../contract/knowledge.js';

export interface ChangedPath {
  path: string;
  /** False when the file was only edited; true when it was added, removed, or renamed. */
  moved: boolean;
}

const MANIFEST =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|pyproject\.toml|poetry\.lock|uv\.lock|requirements[^/]*\.txt|Pipfile(\.lock)?|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?)$/;
const RUNTIME = /(^|\/)(tsconfig[^/]*\.json|\.nvmrc|\.node-version|\.python-version|\.tool-versions|Dockerfile[^/]*)$/;
const TEST_SETUP = /(^|\/)((vitest|jest|playwright|cypress|karma)\.config\.[^/]+|\.mocharc[^/]*|pytest\.ini|tox\.ini|conftest\.py)$/;
const STYLE_RULES = /(^|\/)(\.eslintrc[^/]*|eslint\.config\.[^/]+|\.prettierrc[^/]*|prettier\.config\.[^/]+|biome\.jsonc?|\.editorconfig|ruff\.toml|\.rubocop\.yml)$/;
const DESIGN_TOKENS = /(^|\/)(tailwind\.config\.[^/]+|(tokens|theme)\.[^/]+|[^/]+\.tokens\.json)$/;
const SECRET_NAMES = /(^|\/)\.env\.(example|sample|template)$/;
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|go|rs|rb|java|kt|cs|php|swift|vue|svelte)$/;

const SIGNALS: Record<KnowledgeCategory, (changed: ChangedPath) => boolean> = {
  // The shape of the import graph moves when files do; an edit inside one shows up through the pointers.
  architecture: ({ path, moved }) => moved && SOURCE.test(path),
  stack: ({ path }) => MANIFEST.test(path) || RUNTIME.test(path),
  deps: ({ path }) => MANIFEST.test(path),
  conventions: ({ path }) => STYLE_RULES.test(path),
  'design-system': ({ path }) => DESIGN_TOKENS.test(path),
  'test-scaffold': ({ path }) => TEST_SETUP.test(path) || /(^|\/)package\.json$/.test(path),
  credentials: ({ path }) => SECRET_NAMES.test(path),
};

/** The categories among `built` that `changed` puts out of date, each once. */
export function driftedCategories(
  built: readonly Pick<KnowledgeArtifact, 'category' | 'pointers'>[],
  changed: readonly ChangedPath[],
): KnowledgeCategory[] {
  const drifted = built.filter(({ category, pointers }) =>
    changed.some((c) => SIGNALS[category](c) || pointers.some((p) => pointsAt(p.path, c.path))),
  );
  return [...new Set(drifted.map((artifact) => artifact.category))];
}

/** Whether a pointer to `target`, a file or a directory, covers `path`. */
function pointsAt(target: string, path: string): boolean {
  const base = target.replace(/^\.\//, '').replace(/\/+$/, '');
  return base !== '' && `${path}/`.startsWith(`${base}/`);
}
