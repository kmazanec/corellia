/**
 * `semantic_search` as a leaf meets it: through a real assembly, a real git
 * worktree, and the real broker, with only the embedding provider stood in for.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Goal } from '../../src/contract/goal.js';
import type { ToolResult } from '../../src/contract/tool.js';
import { openLearnAssembly, openSandboxAssembly, type SandboxAssembly } from '../../src/engine/assembly.js';
import { deriveToolDefs } from '../../src/engine/step-loop-tools.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { costSummary } from '../../src/eventlog/projections.js';
import { createRegistry } from '../../src/library/registry.js';
import { ScanningVectorStore } from '../../src/library/semantic-search/scanning-vector-store.js';
import { DEFAULT_INDEXING_LIMITS, SemanticIndex } from '../../src/library/semantic-search/semantic-index.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { FileVectorLog } from '../../src/substrate/file-vector-log.js';
import { ConceptEmbedder } from '../library/concept-embedder.js';

const QUERY = 'where are abandoned carts removed';

const JANITOR = `/** Runs nightly. */
export function reapLeftovers(store: Store, ttlMs: number): void {
  for (const basket of store.leftoverBaskets(ttlMs)) {
    store.discard(basket);
  }
}

export function countTicks(clock: Clock): number {
  let ticks = 0;
  while (clock.advance()) {
    ticks += 1;
  }
  clock.reset();
  return ticks;
}
`;

const FILES: Record<string, string> = {
  'src/janitor.ts': JANITOR,
  'src/greeting.ts': 'export function hello(name: string): string {\n  return `hello ${name}`;\n}\n',
  'docs/billing.md': '# Billing\n\nEach invoice goes out on the first of the month.\n',
  '.gitignore': 'private/\n',
};

const registry = createRegistry(starterTypes());
const cleanups: string[] = [];
let repo: string;
let embedder: ConceptEmbedder;
let index: SemanticIndex;
let store: InMemoryEventStore;

function git(...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, stdio: 'pipe' });
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function commit(files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  git('add', '--all', '--force');
  git('commit', '-qm', 'files');
}

function newIndex(limits = DEFAULT_INDEXING_LIMITS): SemanticIndex {
  const log = new FileVectorLog(join(repo, '.corellia', 'semantic-index'), embedder.space);
  return new SemanticIndex(embedder, new ScanningVectorStore(log), limits);
}

function goalOf(type: string): Goal {
  return {
    id: 'leaf-1', type, parentId: null, title: 't', spec: {}, intent: 'production', scope: ['src/'], memories: [],
    budget: { attempts: 1, tokens: 1000, toolCalls: 10, wallClockMs: 60_000 },
  };
}

const openTree = (rootGoalId = 'tree'): Promise<SandboxAssembly> =>
  openSandboxAssembly({ repoRoot: repo, declaredScripts: {}, semanticIndex: index }, rootGoalId, registry, store);

function call(assembly: SandboxAssembly, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return assembly.broker.execute(goalOf('implement'), { id: 'c1', name, args });
}

const ask = (assembly: SandboxAssembly, query = QUERY, args = {}): Promise<ToolResult> =>
  call(assembly, 'semantic_search', { query, ...args });

const topScore = (result: ToolResult): number => Number.parseFloat(result.output);

/** `path:first-last label` per pointer, best first, with the bracketed notes dropped. */
const pointersIn = (result: ToolResult): string[] =>
  result.output.split('\n').filter((line) => !line.startsWith('[')).map((line) => line.replace(/^-?\d\.\d+ /, ''));

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'semantic-search-'));
  cleanups.push(repo);
  git('init', '-q');
  commit(FILES);
  store = new InMemoryEventStore();
  embedder = new ConceptEmbedder();
  index = newIndex();
});

afterEach(() => {
  for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('finding by meaning', () => {
  it('returns first the region that shares no word with the query, where grep finds nothing', async () => {
    const tree = await openTree();
    for (const word of QUERY.split(' ')) expect(JANITOR.toLowerCase()).not.toContain(word);
    const grep = await call(tree, 'search', { pattern: 'abandoned|cart|removed', path: 'src' });
    expect(grep.output).toBe('');

    const result = await ask(tree);
    expect(result.ok).toBe(true);
    expect(pointersIn(result)[0]).toBe('src/janitor.ts:1-6 reapLeftovers');
    // Pointers, not bodies.
    expect(result.output).not.toContain('store.discard');
  });

  it('narrows to a path, limits the results, and refuses a path outside the repo', async () => {
    const tree = await openTree();
    const docs = await ask(tree, QUERY, { path: 'docs/' });
    expect(pointersIn(docs)).toEqual(['docs/billing.md:1-3 Billing']);
    expect(pointersIn(await ask(tree, QUERY, { limit: 1 }))).toHaveLength(1);
    expect((await ask(tree, QUERY, { path: '../elsewhere' })).ok).toBe(false);
  });
});

describe('freshness', () => {
  it('never returns a region as it was before an uncommitted edit, and embeds only what changed', async () => {
    const tree = await openTree();
    expect(topScore(await ask(tree))).toBeGreaterThan(0.7);
    embedder.takeEmbedded();

    write(tree.worktree.root, 'src/janitor.ts', JANITOR.replace(/leftover|basket|discard|reap/gi, 'widget'));
    const after = await ask(tree);
    expect(after.output).not.toContain('reapLeftovers');
    expect(topScore(after)).toBeLessThan(0.2);
    const [query, ...regions] = embedder.takeEmbedded();
    expect(query).toBe(QUERY);
    expect(regions).toHaveLength(1);
    expect(regions[0]).toContain('widget');

    // The other tree on the same repo still sees the committed text, at no new cost.
    const other = await openTree('other-tree');
    expect(pointersIn(await ask(other))[0]).toBe('src/janitor.ts:1-6 reapLeftovers');
    expect(embedder.takeEmbedded()).toEqual([QUERY]);
  });

  it('points at where a region is now after it moves, without embedding it again', async () => {
    const tree = await openTree();
    await ask(tree);
    embedder.takeEmbedded();
    const root = tree.worktree.root;
    renameSync(join(root, 'src/janitor.ts'), join(root, 'src/night-shift.ts'));
    const padded = `${'// padding\n'.repeat(3)}\n${readFileSync(join(root, 'src/night-shift.ts'), 'utf-8')}`;
    write(root, 'src/night-shift.ts', padded);

    expect(pointersIn(await ask(tree))[0]).toBe('src/night-shift.ts:5-10 reapLeftovers');
    expect(embedder.takeEmbedded().filter((text) => text.includes('leftover'))).toEqual([]);
  });

  it('drops a hit whose region changed while the search was embedding', async () => {
    const tree = await openTree();
    const embed = embedder.embed.bind(embedder);
    embedder.embed = async (texts) => {
      const answer = await embed(texts);
      // A sibling leaf rewrites the file after this search has read it.
      if (texts.some((text) => text.includes('leftover'))) write(tree.worktree.root, 'src/janitor.ts', 'gone\n');
      return answer;
    };
    expect((await ask(tree)).output).not.toContain('janitor.ts');
  });

  it('reuses stored vectors in a new process', async () => {
    await ask(await openTree());
    embedder.takeEmbedded();
    index = newIndex();
    await ask(await openTree('later-tree'));
    expect(embedder.takeEmbedded()).toEqual([QUERY]);
    // The cache does not show up as a change to the operator's repo.
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf-8' });
    expect(status).toBe('');
  });
});

describe('what is sent to the provider', () => {
  it('never includes ignored files, credential paths, credential values, or links', async () => {
    const pem = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
    commit({
      '.env.production': 'CART_TOKEN=abandoned',
      'config/credentials.yml': 'carts: abandoned',
      'private/notes.md': 'abandoned carts',
      'ops/tls.pem': 'abandoned carts',
      'src/signing.ts': `export const cert = \`${pem}\nabandoned carts\`;\n`,
      'src/upload.ts': "export const apiKey = 'zq81-abandoned-carts';\n",
      // Long enough that later pieces of the key are cut away from the line that names it.
      'src/listener-setup.ts': `export const cert = \`${pem}\n${'abandoned carts\n'.repeat(150)}`,
    });
    const outside = mkdtempSync(join(tmpdir(), 'outside-'));
    cleanups.push(outside);
    writeFileSync(join(outside, 'secret.txt'), 'abandoned carts');
    symlinkSync(join(outside, 'secret.txt'), join(repo, 'src/link.txt'));
    git('add', 'src/link.txt');
    git('commit', '-qm', 'link');

    const result = await ask(await openTree());
    const sent = embedder.takeEmbedded().slice(1);
    expect(sent.filter((text) => /abandoned/.test(text))).toEqual([]);
    expect(sent.some((text) => text.includes('leftover'))).toBe(true);
    expect(result.output).toContain('may hold credentials are never indexed');
  });

  it('includes a leaf’s new file in its own worktree, but not an untracked file in the operator’s checkout', async () => {
    const tree = await openTree();
    write(tree.worktree.root, 'src/fresh.ts', 'export const expiredCheckout = purge;\n');
    expect(pointersIn(await ask(tree)).join()).toContain('src/fresh.ts');

    write(repo, 'scratch.txt', 'private thoughts on abandoned carts');
    embedder.takeEmbedded();
    const learn = openLearnAssembly(
      { repoRoot: repo, declaredScripts: {}, semanticIndex: index }, 'learn', registry, store,
    );
    expect(pointersIn(await ask(learn))[0]).toContain('src/janitor.ts');
    expect(embedder.takeEmbedded()).toEqual([QUERY]);
  });
});

describe('cost and limits', () => {
  it('records what the call spent on its event, where the tree total counts it', async () => {
    await ask(await openTree());
    const event = (await store.list({ type: 'tool-call' }))[0]!;
    // The query, then the five regions.
    expect(event).toMatchObject({ tool: 'semantic_search', outcome: 'ran', usage: { promptTokens: 60, costUsd: 0.006 } });
    expect(costSummary(await store.list()).tree.costUsd).toBeCloseTo(0.006);
  });

  it('charges side-by-side searches once for the regions they share', async () => {
    const tree = await openTree();
    await Promise.all([ask(tree), ask(tree), ask(tree)]);
    const regions = embedder.takeEmbedded().filter((text) => text !== QUERY);
    expect(new Set(regions).size).toBe(regions.length);
  });

  it('answers with what it has when a search may not embed everything, and says so', async () => {
    index = newIndex({ ...DEFAULT_INDEXING_LIMITS, charsPerSearch: 250 });
    const tree = await openTree();
    const first = await ask(tree);
    expect(first.output).toMatch(/\[\d of 5 regions are not indexed yet and were not ranked\. Call again/);
    for (let i = 0; i < 4; i++) await ask(tree);
    const complete = await ask(tree);
    expect(complete.output).not.toContain('not indexed yet');
    expect(pointersIn(complete)[0]).toBe('src/janitor.ts:1-6 reapLeftovers');
  });

  it('names a provider failure instead of passing off a partial answer as whole', async () => {
    const tree = await openTree();
    embedder.failure = 'embedding provider answered HTTP 503';
    const result = await ask(tree);
    expect(result).toMatchObject({ ok: true });
    expect(result.output).toContain('5 of 5 regions are not indexed yet and were not ranked (embedding provider answered HTTP 503)');

    const refused = await ask(tree);
    expect(refused).toMatchObject({ ok: false, output: 'semantic_search: embedding provider answered HTTP 503' });
  });
});

describe('who is offered it', () => {
  const offered = (assembly: SandboxAssembly, type: string): string[] =>
    deriveToolDefs(registry.get(type).grants, assembly.broker as never).map((def) => def.name);

  it('offers it to every type that may read, and to nobody when no index is configured', async () => {
    const on = await openTree();
    expect(offered(on, 'implement')).toContain('semantic_search');
    expect(offered(on, 'deep-dive-region')).toContain('semantic_search');

    const off = await openSandboxAssembly({ repoRoot: repo, declaredScripts: {} }, 'off', registry, store);
    expect(offered(off, 'implement')).not.toContain('semantic_search');
    expect(offered(off, 'implement')).toContain('search');
  });
});
