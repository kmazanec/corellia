import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { semanticSearchFromEnv } from '../../src/daemon/semantic-search.js';
import { openLearnAssembly } from '../../src/engine/assembly.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';

const KEY = 'a-key-value-nobody-may-see';

let repo: string;
let logged: string[];

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'semantic-env-'));
  logged = [];
  for (const method of ['log', 'warn'] as const) {
    vi.spyOn(console, method).mockImplementation((line: string) => void logged.push(line));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

describe('semanticSearchFromEnv', () => {
  it('is silent and off when no embedding model is named', () => {
    expect(semanticSearchFromEnv(repo, null, { OPENROUTER_API_KEY: KEY, DATABASE_URL: 'postgres://x' })).toEqual({});
    expect(logged).toEqual([]);
  });

  it.each([
    ['its key is missing', {}],
    ['its key is in a variable the repo’s own scripts would see', {
      CORELLIA_EMBEDDINGS_API_KEY_ENV: 'EMBED_ACCESS', EMBED_ACCESS: KEY,
    }],
  ])('is off, with a reason and no value, when %s', (_why, env) => {
    expect(semanticSearchFromEnv(repo, null, { CORELLIA_EMBEDDINGS_MODEL: 'm', ...env })).toEqual({});
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^\[semantic-search\] off: /);
    expect(logged[0]).not.toContain(KEY);
  });

  it('searches through the configured endpoint, keeping the key out of the log, the events, and the disk', async () => {
    writeFileSync(join(repo, 'notes.md'), '# Notes\n\nSomething worth finding.\n');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['add', 'notes.md'], { cwd: repo });
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      requests.push(url);
      expect((init.headers as Record<string, string>)['authorization']).toBe(`Bearer ${KEY}`);
      const { input } = JSON.parse(init.body as string) as { input: string[] };
      return new Response(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [1, index] })) }));
    });

    const wiring = semanticSearchFromEnv(repo, null, {
      CORELLIA_EMBEDDINGS_MODEL: 'm',
      CORELLIA_EMBEDDINGS_BASE_URL: 'https://embed.example/v1',
      CORELLIA_EMBEDDINGS_API_KEY_ENV: 'EMBED_API_KEY',
      EMBED_API_KEY: KEY,
    });
    expect(logged).toEqual(['[semantic-search] on: text from the target repo is sent to embed.example']);

    const store = new InMemoryEventStore();
    const { broker } = openLearnAssembly(
      { repoRoot: repo, declaredScripts: {}, ...wiring }, 'root', createRegistry(starterTypes()), store,
    );
    const goal = { id: 'g', type: 'deep-dive-region', scope: [] } as never;
    const result = await broker.execute(goal, { id: 'c', name: 'semantic_search', args: { query: 'what to find' } });

    expect(result.output).toBe('1.000 notes.md:1-3 Notes');
    expect(new Set(requests)).toEqual(new Set(['https://embed.example/v1/embeddings']));
    const dir = join(repo, '.corellia', 'semantic-index');
    expect(existsSync(dir)).toBe(true);
    const written = readdirSync(dir).map((file) => file + readFileSync(join(dir, file), 'utf-8')).join('\n');
    expect(written + JSON.stringify(await store.list())).not.toContain(KEY);
  });
});
