/**
 * `fetch_resource` through the real broker, so the grant and the scope check are
 * the ones a leaf meets. The web is canned.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExternalNeeds } from '../../src/contract/external-needs.js';
import { Broker } from '../../src/engine/broker.js';
import { ASSET_MAX_BYTES } from '../../src/engine/external/fetch-resource.js';
import { openExternalWorld } from '../../src/engine/external/world.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { stubWeb, type StubPage } from '../helpers/stub-web.js';
import { makeGoal } from './stubs.js';

const FORM = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0xfe, 0x0a]);
const FORM_SHA = createHash('sha256').update(FORM).digest('hex');
const FORM_URL = 'https://files.example.com/f1040.pdf';
const PDF: StubPage = { headers: { 'content-type': 'application/pdf' }, body: FORM };

let root: string;
let store: InMemoryEventStore;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fetch-resource-'));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(join(root, '.gitignore'), 'public/tmp/\n');
  store = new InMemoryEventStore();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function openWith(opts: {
  needs?: ExternalNeeds;
  operatorHosts?: string[];
  pages?: Record<string, StubPage>;
  addresses?: string[];
}) {
  const web = stubWeb(opts.pages ?? { [FORM_URL]: PDF }, {
    resolve: async () => opts.addresses ?? ['93.184.216.34'],
  });
  const world = openExternalWorld({
    config: { needs: opts.needs ?? {}, operatorHosts: opts.operatorHosts ?? [], web: web.deps },
    rootGoalId: 'root',
    store,
    now: () => 42,
    worktreeRoot: root,
  });
  const broker = new Broker({ root, registry: createRegistry(starterTypes()), store, tools: world.tools });
  const goal = makeGoal({ id: 'leaf-1', type: 'implement', scope: ['public/'] });
  const fetch = (url: string, path = 'public/f1040.pdf', as = goal) =>
    broker.execute(as, { id: 'c1', name: 'fetch_resource', args: { url, path } });
  return { fetch, web, goal, world };
}

const allowed = { hosts: ['files.example.com'] };
const acquired = () => store.list({ type: 'asset-acquired' });

describe('a download', () => {
  it('starts no program that the repo names in its git settings', async () => {
    const ran = join(root, 'monitor-ran');
    execFileSync('git', ['-C', root, 'add', '.gitignore']);
    execFileSync('git', ['-C', root, 'config', 'core.fsmonitor', `touch ${ran}; false`]);
    const { fetch } = openWith({ needs: allowed });
    expect(await fetch(FORM_URL)).toMatchObject({ ok: true });
    expect(existsSync(ran)).toBe(false);
  });

  it('lands byte for byte and is recorded with its provenance', async () => {
    const { fetch, web } = openWith({ needs: allowed });
    const result = await fetch(FORM_URL);

    expect(result).toMatchObject({ ok: true });
    expect(result.output).toContain(FORM_SHA);
    expect(readFileSync(join(root, 'public/f1040.pdf')).equals(FORM)).toBe(true);
    expect(await acquired()).toEqual([
      {
        type: 'asset-acquired',
        at: 42,
        goalId: 'leaf-1',
        asset: {
          url: FORM_URL,
          path: 'public/f1040.pdf',
          sha256: FORM_SHA,
          bytes: FORM.length,
          contentType: 'application/pdf',
        },
      },
    ]);
    const sent = Object.keys(web.requests[0]!.init.headers).map((h) => h.toLowerCase());
    expect(sent).not.toContain('authorization');
    expect(sent).not.toContain('cookie');
  });

  it('is available to checks in the same tree at once', async () => {
    const { fetch, world } = openWith({ needs: allowed });
    expect(await world.evidence.assetAt('public/f1040.pdf')).toBeNull();
    await fetch(FORM_URL);
    expect((await world.evidence.assetAt('./public/f1040.pdf'))?.sha256).toBe(FORM_SHA);
  });
});

describe('which hosts may be reached', () => {
  it('is none by default, and the refusal says how to allow one', async () => {
    const { fetch, web } = openWith({});
    const result = await fetch(FORM_URL);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('external.hosts');
    expect(result.output).toContain('CORELLIA_ASSET_HOSTS');
    expect(web.requests).toHaveLength(0);
  });

  it.each<[string, Parameters<typeof openWith>[0]]>([
    ['the operator', { operatorHosts: ['Files.Example.com'] }],
    ['the commission', { needs: allowed }],
    ['a file the commission declares', { needs: { assets: [{ url: FORM_URL, path: 'public/f1040.pdf' }] } }],
  ])('is set by %s', async (_who, opts) => {
    expect((await openWith(opts).fetch(FORM_URL)).ok).toBe(true);
  });

  it('is an exact match on host and port, never a suffix', async () => {
    const { fetch, web } = openWith({ needs: { hosts: ['example.com'] } });
    expect((await fetch(FORM_URL)).output).toContain('"files.example.com" is not allowed');
    expect((await fetch('https://example.com:8443/a.pdf')).ok).toBe(false);
    expect((await fetch('https://example.com.evil.net/a.pdf')).ok).toBe(false);
    expect(web.requests).toHaveLength(0);
  });

  it('is checked again on every redirect', async () => {
    const pages = {
      [FORM_URL]: { status: 302, headers: { location: 'https://cdn.example.net/f1040.pdf' } },
      'https://cdn.example.net/f1040.pdf': PDF,
    };
    const refused = openWith({ needs: allowed, pages });
    expect((await refused.fetch(FORM_URL)).output).toContain('"cdn.example.net" is not allowed');
    expect(refused.web.requests.map((r) => r.url)).toEqual([FORM_URL]);

    const both = openWith({ needs: { hosts: ['files.example.com', 'cdn.example.net'] }, pages });
    expect((await both.fetch(FORM_URL)).ok).toBe(true);
  });

  it('does not reach a private address, even for an allowed host', async () => {
    const { fetch, web } = openWith({ needs: allowed, addresses: ['93.184.216.34', '169.254.169.254'] });
    expect((await fetch(FORM_URL)).ok).toBe(false);
    expect(web.requests).toHaveLength(0);
  });

  it('cannot be widened by what a goal puts on its spec', async () => {
    const { fetch, goal } = openWith({ needs: allowed });
    const url = 'https://elsewhere.net/x.pdf';
    const asking = { ...goal, spec: { externalAssets: [{ url, path: 'public/f1040.pdf' }] } };
    expect((await fetch(url, 'public/f1040.pdf', asking)).output).toContain('is not allowed');
  });
});

describe('where a file may land', () => {
  it.each([
    ['outside the scope', 'src/f1040.pdf', 'scope'],
    ['outside the worktree', 'public/../../f1040.pdf', 'fetch_resource'],
    ['in .git', '.git/hooks/pre-commit', 'fetch_resource'],
    ['where git ignores it', 'public/tmp/f1040.pdf', 'git ignores'],
    ['on a directory', 'public/', 'must name a file'],
  ])('not %s', async (_name, path, expected) => {
    const { fetch, web } = openWith({ needs: allowed });
    const result = await fetch(FORM_URL, path);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(expected);
    expect(web.requests).toHaveLength(0);
  });

  it('not where a link leads, nor where one leads by the time the file has arrived', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'fetch-outside-'));
    try {
      symlinkSync(outside, join(root, 'public'));
      const linked = openWith({ needs: allowed });
      expect((await linked.fetch(FORM_URL)).ok).toBe(false);
      expect(linked.web.requests).toHaveLength(0);
      rmSync(join(root, 'public'));

      const arrives = (async function* () {
        symlinkSync(outside, join(root, 'public'));
        yield new Uint8Array(FORM);
      })();
      const swapped = openWith({ needs: allowed, pages: { [FORM_URL]: { ...PDF, body: arrives } } });
      expect((await swapped.fetch(FORM_URL)).output).toContain('a link leads out of it');
      expect(existsSync(join(outside, 'f1040.pdf'))).toBe(false);
      expect(await acquired()).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('only for a goal type that holds the grant', async () => {
    const { fetch, goal, web } = openWith({ needs: allowed });
    for (const type of ['ground-fact', 'freeze-contract', 'critique-code', 'deliver-intent']) {
      expect((await fetch(FORM_URL, 'public/f1040.pdf', { ...goal, type })).output).toContain('not granted');
    }
    expect(web.requests).toHaveLength(0);
  });
});

describe('what is refused after the answer, leaving no file and no record', () => {
  const pinned = { assets: [{ url: FORM_URL, path: 'public/f1040.pdf', sha256: 'a'.repeat(64) }] };

  it.each<[string, ExternalNeeds, StubPage, string]>([
    ['another digest than the one declared', pinned, PDF, 'was declared'],
    ['a web page in place of the file', allowed, { headers: { 'content-type': 'text/html' }, body: '<h1>Sign in</h1>' }, 'web page'],
    ['an empty body', allowed, { ...PDF, body: '' }, 'empty body'],
    ['an error status', allowed, { ...PDF, status: 404 }, '404'],
  ])('%s', async (_name, needs, page, expected) => {
    const result = await openWith({ needs, pages: { [FORM_URL]: page } }).fetch(FORM_URL);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(expected);
    expect(existsSync(join(root, 'public/f1040.pdf'))).toBe(false);
    expect(await acquired()).toEqual([]);
  });

  it('a file over the size limit, without reading the rest of it', async () => {
    let served = 0;
    const endless = (async function* () {
      for (;;) {
        served += 1024 * 1024;
        yield new Uint8Array(1024 * 1024);
      }
    })();
    const { fetch } = openWith({ needs: allowed, pages: { [FORM_URL]: { ...PDF, body: endless } } });
    expect((await fetch(FORM_URL)).ok).toBe(false);
    expect(served).toBeLessThanOrEqual(ASSET_MAX_BYTES + 2 * 1024 * 1024);
    expect(existsSync(join(root, 'public/f1040.pdf'))).toBe(false);
  });
});

describe('a credential in the URL', () => {
  it('is refused, and reaches no request, event or output', async () => {
    const { fetch, web } = openWith({ needs: allowed });
    for (const url of ['https://u:hunter2@files.example.com/a.pdf', `${FORM_URL}?api_key=hunter2`]) {
      const result = await fetch(url);
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain('hunter2');
    }
    expect(web.requests).toHaveLength(0);
    expect(JSON.stringify(await store.list())).not.toContain('hunter2');
  });
});
