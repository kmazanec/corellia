/**
 * The brokered `semantic_search` tool: a question in, ranked pointers out.
 *
 * It follows the pointers-not-bodies rule of the retrieval API (ADR-019): the
 * answer says where to look, and the caller reads the region itself. It is built
 * only when an index is configured, so a factory without an embedding provider
 * never offers a leaf a tool that would refuse every call.
 */

import type { Goal, Usage } from '../../contract/goal.js';
import type { ToolImpl } from '../../contract/tool.js';
import { normalizeCorpusPath, type CorpusView } from './corpus.js';
import type { SearchOutcome, SemanticIndex } from './semantic-index.js';
import { holdsCredentialValue } from './withheld.js';

const DEFAULT_RESULTS = 8;
const MAX_RESULTS = 25;
const MAX_QUERY_CHARS = 2_000;

/** Which worktree the tool searches, and the repo that worktree belongs to. */
export interface SemanticSearchRoots {
  root: string;
  repoRoot: string;
}

/** The tool as a list to register: empty when no index is configured. */
export function semanticSearchTools(
  index: SemanticIndex | undefined,
  { root, repoRoot }: SemanticSearchRoots,
): ToolImpl[] {
  if (index === undefined) return [];
  // A tree's worktree holds only what the factory put there; the repo's own
  // checkout may hold an operator's untracked files.
  return [semanticSearchTool(index, { root, includeUntracked: root !== repoRoot })];
}

function semanticSearchTool(index: SemanticIndex, view: CorpusView): ToolImpl {
  return {
    def: {
      name: 'semantic_search',
      description:
        'Find the regions of the repo closest in MEANING to a question, even when they share no words with it. ' +
        'Ask in plain words: "where are abandoned checkouts cleaned up?". Returns ranked pointers, one per line ' +
        '(score, path:first-last line, symbol or heading), never file contents: open a region with read_file ' +
        '(offset, limit) before relying on it. Use `search` instead for an exact identifier, string, or error message.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to look for, described in plain words.' },
          path: {
            type: 'string',
            description: 'Relative directory or file to search within (optional; default the whole repo).',
          },
          limit: {
            type: 'number',
            description: `Maximum number of pointers (optional; default ${DEFAULT_RESULTS}, at most ${MAX_RESULTS}).`,
          },
        },
        required: ['query'],
      },
    },

    async execute(_goal: Goal, args: Record<string, unknown>) {
      const query = typeof args['query'] === 'string' ? args['query'].trim().slice(0, MAX_QUERY_CHARS) : '';
      if (query.length === 0) return refuse('query must be a non-empty string');
      if (holdsCredentialValue(query)) return refuse('the query holds something shaped like a credential');

      const path = typeof args['path'] === 'string' ? normalizeCorpusPath(args['path']) : undefined;
      if (path === null) return refuse(`path "${String(args['path'])}" is outside the sandbox root`);

      let usage: Usage | undefined;
      const spent = (): { usage?: Usage } => (usage === undefined ? {} : { usage });
      try {
        const outcome = await index.search(
          view,
          { query, limit: resultLimit(args['limit']), ...(path !== undefined ? { path } : {}) },
          (request) => {
            usage = usage === undefined ? request : addUsage(usage, request);
          },
        );
        return { ok: true, output: renderOutcome(outcome, path), ...spent() };
      } catch (err) {
        return { ...refuse(err instanceof Error ? err.message : String(err)), ...spent() };
      }
    },
  };
}

function refuse(reason: string): { ok: false; output: string } {
  return { ok: false, output: `semantic_search: ${reason}` };
}

function resultLimit(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_RESULTS;
  return Math.min(MAX_RESULTS, Math.max(1, Math.floor(raw)));
}

function addUsage(a: Usage, b: Usage): Usage {
  const costUsd = a.costUsd === undefined && b.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0);
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

function renderOutcome(outcome: SearchOutcome, path: string | undefined): string {
  const where = path === undefined ? '' : ` under ${path}`;
  const lines = outcome.pointers.map(
    (p) => `${p.score.toFixed(3)} ${p.path}:${p.startLine}-${p.endLine} ${p.label}`,
  );
  if (lines.length === 0) lines.push(`semantic_search: no indexed regions${where}`);

  if (outcome.unindexed > 0) {
    const why = outcome.indexingFailure === undefined ? '' : ` (${outcome.indexingFailure})`;
    lines.push(
      `[${outcome.unindexed} of ${outcome.regions} regions${where} are not indexed yet and were not ranked${why}. ` +
        'Call again to index more, or narrow with path.]',
    );
  }
  if (outcome.withheld > 0) {
    lines.push(
      `[${outcome.withheld} file(s) or region(s)${where} that may hold credentials are never indexed; use search for those.]`,
    );
  }
  return lines.join('\n');
}
