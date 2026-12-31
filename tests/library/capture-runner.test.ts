import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, get as httpGet, type Server } from 'node:http';

import { createCaptureRunner, validateDeclaredCaptures } from '../../src/library/capture-runner.js';
import type { DeclaredCaptures } from '../../src/contract/capture.js';
import { createScriptRunner, type ScriptRunner } from '../../src/library/script-runner.js';
import type { BrowserLauncher, ScreenshotJob } from '../../src/library/browser-capture.js';

const roots: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  for (const s of servers.splice(0)) s.close();
});
function tmpRoot(): string {
  const r = mkdtempSync(join(tmpdir(), 'cap-'));
  roots.push(r);
  return r;
}

/** A ScriptRunner stub that runs a supplied side effect and reports ok/exit. */
function stubRunner(effect: (name: string) => Promise<{ ok: boolean }>): ScriptRunner {
  return {
    async run(name: string) {
      const { ok } = await effect(name);
      return { ok, exitStatus: ok ? 0 : 1, output: ok ? 'ok' : 'fail', fullOutput: '', durationMs: 1, timedOut: false };
    },
  };
}

const OK = { ok: true, exitStatus: 0, output: '', fullOutput: '', durationMs: 1, timedOut: false };
const STOPPED = { ...OK, ok: false, exitStatus: null };

/** A ScriptRunner whose script serves `body` on `port` until it is stopped. */
function servingRunner(port: number, body: string): ScriptRunner {
  return {
    run: (_name, _target, _timeLimitMs, signal) =>
      new Promise((resolve) => {
        const server = createServer((_req, res) => res.end(body)).listen(port, '127.0.0.1');
        signal!.addEventListener('abort', () => server.close(() => resolve(STOPPED)));
      }),
  };
}

/** A ScriptRunner whose script stays running and never serves anything. */
const stubbornRunner: ScriptRunner = {
  run: (_name, _target, _timeLimitMs, signal) => new Promise((resolve) => signal!.addEventListener('abort', () => resolve(STOPPED))),
};

/** A loopback port nothing listens on. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('createCaptureRunner', () => {
  it('refuses an undeclared capture name', async () => {
    const run = createCaptureRunner(tmpRoot(), {}, stubRunner(async () => ({ ok: true })));
    const r = await run('nope');
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/not in the declared set/);
  });

  it('render-document passes when the render script writes non-empty output', async () => {
    const root = tmpRoot();
    const captures: DeclaredCaptures = {
      doc: { kind: 'render-document', file: 'in.txt', renderScript: 'render', outputPath: 'out.txt' },
    };
    const runner = stubRunner(async () => {
      writeFileSync(join(root, 'out.txt'), 'rendered', 'utf8');
      return { ok: true };
    });
    const r = await createCaptureRunner(root, captures, runner)('doc');
    expect(r.ok).toBe(true);
    expect(r.outputRef).toBe('out.txt');
  });

  it('render-document fails when the render script succeeds but writes nothing', async () => {
    const root = tmpRoot();
    const captures: DeclaredCaptures = {
      doc: { kind: 'render-document', file: 'in.txt', renderScript: 'render', outputPath: 'out.txt' },
    };
    const r = await createCaptureRunner(root, captures, stubRunner(async () => ({ ok: true })))('doc');
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/no output/);
  });

  it('render-document fails when the render script exits non-zero', async () => {
    const root = tmpRoot();
    const captures: DeclaredCaptures = {
      doc: { kind: 'render-document', file: 'in.txt', renderScript: 'render', outputPath: 'out.txt' },
    };
    const r = await createCaptureRunner(root, captures, stubRunner(async () => ({ ok: false })))('doc');
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/render script/);
  });

  it('drive-endpoint drives a loopback server and captures the response', async () => {
    const root = tmpRoot();
    const port = await freePort();
    const captures: DeclaredCaptures = {
      health: { kind: 'drive-endpoint', startScript: 'serve', port, method: 'GET', path: '/health', outputPath: 'resp.txt', timeoutMs: 3000 },
    };
    const r = await createCaptureRunner(root, captures, servingRunner(port, 'healthy'))('health');
    expect(r.ok).toBe(true);
    expect(readFileSync(join(root, 'resp.txt'), 'utf8')).toBe('healthy');
  });

  it('drive-endpoint fails when the server never becomes ready', async () => {
    const root = tmpRoot();
    const captures: DeclaredCaptures = {
      health: { kind: 'drive-endpoint', startScript: 'noop', port: 59999, method: 'GET', path: '/x', outputPath: 'resp.txt', timeoutMs: 800 },
    };
    const r = await createCaptureRunner(root, captures, stubbornRunner)('health');
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/did not become ready/);
  });

  it('rejects an output path that escapes the worktree', async () => {
    const root = tmpRoot();
    const captures: DeclaredCaptures = {
      doc: { kind: 'render-document', file: 'in.txt', renderScript: 'render', outputPath: '../escape.txt' },
    };
    const r = await createCaptureRunner(root, captures, stubRunner(async () => ({ ok: true })))('doc');
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/worktree-relative/);
    expect(existsSync(join(root, '..', 'escape.txt'))).toBe(false);
  });

  it('writes no response where a link leads out of the worktree, even one the start script makes', async () => {
    const outside = tmpRoot();
    const root = tmpRoot();
    const port = await freePort();
    const captures: DeclaredCaptures = {
      health: { kind: 'drive-endpoint', startScript: 'start', port, method: 'GET', path: '/', outputPath: 'out/resp.txt', timeoutMs: 3000 },
    };
    const serving = servingRunner(port, 'body');
    const start: ScriptRunner = {
      run(...args) {
        symlinkSync(outside, join(root, 'out'));
        return serving.run(...args);
      },
    };
    const r = await createCaptureRunner(root, captures, start)('health');
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('leads out of the worktree');
    expect(existsSync(join(outside, 'resp.txt'))).toBe(false);
  });
});

describe('the server a capture reads from', () => {
  /** A repo whose `start` serves `answer.txt` as it was when the server started, a level below npm. */
  async function repo(answer: string): Promise<{ root: string; port: number; run: (name: string) => ReturnType<ReturnType<typeof createCaptureRunner>> }> {
    const root = tmpRoot();
    const port = await freePort();
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'shop', version: '1.0.0', scripts: { start: 'node server.mjs' } }));
    writeFileSync(join(root, 'answer.txt'), answer);
    writeFileSync(
      join(root, 'server.mjs'),
      `import { createServer } from 'node:http'; import { readFileSync } from 'node:fs';
       const answer = readFileSync('answer.txt'); createServer((_q, res) => res.end(answer)).listen(${port}, '127.0.0.1');`,
    );
    const endpoint = (outputPath: string) => ({ kind: 'drive-endpoint' as const, startScript: 'start', port, method: 'GET' as const, path: '/', outputPath, timeoutMs: 20_000 });
    const captures: DeclaredCaptures = { home: endpoint('home.txt'), about: endpoint('about.txt') };
    return { root, port, run: createCaptureRunner(root, captures, createScriptRunner(root, { start: 'npm-script:start' })) };
  }

  it('is started from the code as it is at each capture, and gone when the capture is over', async () => {
    const { root, run } = await repo('old code');
    expect(await run('home')).toMatchObject({ ok: true });
    writeFileSync(join(root, 'answer.txt'), 'new code');
    expect(await run('home')).toMatchObject({ ok: true });
    expect(readFileSync(join(root, 'home.txt'), 'utf8')).toBe('new code');
  });

  it('is shared by no two captures that run at once on one port', async () => {
    const { root, run } = await repo('hello');
    expect(await Promise.all([run('home'), run('about')])).toMatchObject([{ ok: true }, { ok: true }]);
    expect(readFileSync(join(root, 'about.txt'), 'utf8')).toBe('hello');
  });

  it('is never one that has the port already', async () => {
    const { root, port, run } = await repo('hello');
    const other = createServer((_req, res) => res.end('another job'));
    servers.push(other);
    await new Promise<void>((resolve) => other.listen(port, '127.0.0.1', resolve));
    expect(await run('home')).toMatchObject({ ok: false, detail: expect.stringContaining(`127.0.0.1:${port} already answers`) });
    expect(existsSync(join(root, 'home.txt'))).toBe(false);
  });

  it('is not waited for once its script has failed, and the script says why', async () => {
    const { root, run } = await repo('hello');
    writeFileSync(join(root, 'server.mjs'), 'console.error("no such module: shop"); process.exit(1);');
    expect(await run('home')).toMatchObject({ ok: false, detail: expect.stringMatching(/start script "start" failed \(exit 1\).*no such module/s) });
  });
});

/**
 * A fake BrowserLauncher: instead of a real browser, it GETs the URL over loopback
 * and writes the fetched bytes to the PNG path. This exercises the whole built-in
 * path — resolve launcher → bring server up → wait for port → drive → write PNG →
 * deterministic floor — with no browser download, and records the URL it drove.
 */
function fetchingLauncher(seen: ScreenshotJob[]): BrowserLauncher {
  return async (job) => {
    seen.push(job);
    const body = await new Promise<string>((resolve, reject) => {
      httpGet(job.url, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }).on('error', reject);
    });
    writeFileSync(job.outputAbsPath, `PNG:${body}`, 'utf8');
  };
}

describe('createCaptureRunner built-in screenshot (fallback)', () => {
  it('drives the built-in static server and writes a PNG via the injected launcher', async () => {
    const root = tmpRoot();
    writeFileSync(join(root, 'index.html'), '<h1>hello ui</h1>', 'utf8');
    const captures: DeclaredCaptures = {
      home: { kind: 'screenshot-ui', screenshotMode: 'built-in', route: '/', outputPath: 'shot.png', timeoutMs: 4000 },
    };
    const seen: ScreenshotJob[] = [];
    // No serve script is used, so the ScriptRunner is never invoked.
    const runner = stubRunner(async () => ({ ok: true }));
    const run = createCaptureRunner(root, captures, runner, async () => fetchingLauncher(seen));
    const r = await run('home');
    expect(r.ok).toBe(true);
    expect(r.outputRef).toBe('shot.png');
    expect(readFileSync(join(root, 'shot.png'), 'utf8')).toBe('PNG:<h1>hello ui</h1>');
    expect(seen[0]?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  });

  it('serves a nested staticDir and route', async () => {
    const root = tmpRoot();
    mkdirSync(join(root, 'public'), { recursive: true });
    writeFileSync(join(root, 'public', 'about.html'), '<p>about page</p>', 'utf8');
    const captures: DeclaredCaptures = {
      about: { kind: 'screenshot-ui', screenshotMode: 'built-in', staticDir: 'public', route: '/about.html', outputPath: 'about.png', timeoutMs: 4000 },
    };
    const seen: ScreenshotJob[] = [];
    const run = createCaptureRunner(root, captures, stubRunner(async () => ({ ok: true })), async () => fetchingLauncher(seen));
    const r = await run('about');
    expect(r.ok).toBe(true);
    expect(readFileSync(join(root, 'about.png'), 'utf8')).toBe('PNG:<p>about page</p>');
  });

  it('uses a declared serve script + port when startScript is present', async () => {
    const root = tmpRoot();
    const port = await freePort();
    const captures: DeclaredCaptures = {
      ui: { kind: 'screenshot-ui', screenshotMode: 'built-in', startScript: 'serve', port, route: '/', outputPath: 'ui.png', timeoutMs: 4000 },
    };
    const seen: ScreenshotJob[] = [];
    const run = createCaptureRunner(root, captures, servingRunner(port, '<b>served</b>'), async () => fetchingLauncher(seen));
    const r = await run('ui');
    expect(r.ok).toBe(true);
    expect(readFileSync(join(root, 'ui.png'), 'utf8')).toBe('PNG:<b>served</b>');
    expect(seen[0]?.url).toBe(`http://127.0.0.1:${port}/`);
  });

  it('degrades to a clear failure when no browser is resolvable (playwright absent)', async () => {
    const root = tmpRoot();
    writeFileSync(join(root, 'index.html'), '<h1>x</h1>', 'utf8');
    const captures: DeclaredCaptures = {
      home: { kind: 'screenshot-ui', screenshotMode: 'built-in', route: '/', outputPath: 'shot.png' },
    };
    const run = createCaptureRunner(root, captures, stubRunner(async () => ({ ok: true })), async () => null);
    const r = await run('home');
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/no headless browser is installed/);
    expect(existsSync(join(root, 'shot.png'))).toBe(false);
  });

  it('fails when the launcher writes nothing (the deterministic floor)', async () => {
    const root = tmpRoot();
    writeFileSync(join(root, 'index.html'), '<h1>x</h1>', 'utf8');
    const captures: DeclaredCaptures = {
      home: { kind: 'screenshot-ui', screenshotMode: 'built-in', route: '/', outputPath: 'shot.png', timeoutMs: 4000 },
    };
    // A launcher that "succeeds" but writes no file — the floor must reject it.
    const noopLauncher: BrowserLauncher = async () => {};
    const run = createCaptureRunner(root, captures, stubRunner(async () => ({ ok: true })), async () => noopLauncher);
    const r = await run('home');
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/produced no image/);
  });

  it('script mode is unchanged and never resolves a browser (repo-script precedence)', async () => {
    const root = tmpRoot();
    const captures: DeclaredCaptures = {
      ui: { kind: 'screenshot-ui', startScript: 'shot', port: 4321, route: '/', outputPath: 'ui.png', timeoutMs: 4000 },
    };
    let resolverCalled = false;
    const runner = stubRunner(async () => {
      writeFileSync(join(root, 'ui.png'), 'repo-png', 'utf8');
      return { ok: true };
    });
    const run = createCaptureRunner(root, captures, runner, async () => {
      resolverCalled = true;
      return null;
    });
    const r = await run('ui');
    expect(r.ok).toBe(true);
    expect(resolverCalled).toBe(false);
    expect(readFileSync(join(root, 'ui.png'), 'utf8')).toBe('repo-png');
  });
});

describe('validateDeclaredCaptures', () => {
  it('accepts a well-formed capture whose script is declared', () => {
    const err = validateDeclaredCaptures(
      { doc: { kind: 'render-document', file: 'in.txt', renderScript: 'render', outputPath: 'out.txt' } },
      new Set(['render']),
    );
    expect(err).toBeNull();
  });

  it('rejects a capture referencing an undeclared script', () => {
    const err = validateDeclaredCaptures(
      { doc: { kind: 'render-document', file: 'in.txt', renderScript: 'ghost', outputPath: 'out.txt' } },
      new Set(['render']),
    );
    expect(err).toMatch(/undeclared script/);
  });

  it('rejects an out-of-bounds output path', () => {
    const err = validateDeclaredCaptures(
      { doc: { kind: 'render-document', file: 'in.txt', renderScript: 'render', outputPath: '/etc/passwd' } },
      new Set(['render']),
    );
    expect(err).toMatch(/worktree-relative/);
  });

  it('rejects an invalid port', () => {
    const err = validateDeclaredCaptures(
      { ui: { kind: 'screenshot-ui', startScript: 'start', port: 0, route: '/', outputPath: 'shot.png' } },
      new Set(['start']),
    );
    expect(err).toMatch(/invalid port/);
  });

  it('rejects a script-mode screenshot with no startScript', () => {
    const err = validateDeclaredCaptures(
      { ui: { kind: 'screenshot-ui', route: '/', outputPath: 'shot.png' } },
      new Set(),
    );
    expect(err).toMatch(/must declare a startScript/);
  });

  it('accepts a built-in static screenshot with no startScript or port', () => {
    const err = validateDeclaredCaptures(
      { ui: { kind: 'screenshot-ui', screenshotMode: 'built-in', staticDir: 'public', route: '/', outputPath: 'shot.png' } },
      new Set(),
    );
    expect(err).toBeNull();
  });

  it('requires a port for a built-in screenshot that uses a serve script', () => {
    const err = validateDeclaredCaptures(
      { ui: { kind: 'screenshot-ui', screenshotMode: 'built-in', startScript: 'serve', route: '/', outputPath: 'shot.png' } },
      new Set(['serve']),
    );
    expect(err).toMatch(/invalid port/);
  });

  it('rejects a built-in screenshot whose serve script is undeclared', () => {
    const err = validateDeclaredCaptures(
      { ui: { kind: 'screenshot-ui', screenshotMode: 'built-in', startScript: 'ghost', port: 3000, route: '/', outputPath: 'shot.png' } },
      new Set(),
    );
    expect(err).toMatch(/undeclared script/);
  });

  it('rejects an out-of-bounds staticDir', () => {
    const err = validateDeclaredCaptures(
      { ui: { kind: 'screenshot-ui', screenshotMode: 'built-in', staticDir: '../secrets', route: '/', outputPath: 'shot.png' } },
      new Set(),
    );
    expect(err).toMatch(/staticDir must be worktree-relative/);
  });
});
