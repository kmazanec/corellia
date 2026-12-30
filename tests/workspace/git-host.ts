/**
 * A stand-in for GitHub's git endpoint: real repos behind git's own HTTP server,
 * which lets in only the token it is told to. Point git at it through
 * `GIT_CONFIG_GLOBAL`, and every `https://github.com/` address goes there.
 */

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';

export interface GitHost {
  /** The git config that sends github.com here. */
  configPath: string;
  /** The password asked for, or what decides whether one will do; null lets anyone in. */
  token: string | ((password: string) => boolean) | null;
  /** Answer every request with a 503. */
  down: boolean;
  /** Take requests and never answer them. */
  stalled: boolean;
  /** How many requests have come in. */
  requests: number;
  /** Write files to a branch of a repo, making both as needed. A new branch starts at the last commit made, one that exists at its own head when `from` names it. Returns the new commit. */
  commit(repo: string, files: Record<string, string>, branch?: string, from?: string): string;
  /** Run git in the hosted repo. */
  git(repo: string, ...args: string[]): string;
  close(): Promise<void>;
}

export async function startGitHost(dir: string): Promise<GitHost> {
  const root = join(dir, 'github');
  const bareOf = (repo: string): string => join(root, `${repo}.git`);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

  const server = createServer((req, res) => {
    host.requests += 1;
    if (host.stalled) return;
    if (host.down) return void res.writeHead(503).end();
    if (host.token !== null && !letsIn(host.token, req.headers.authorization)) {
      return void res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end();
    }
    serveGit(root, req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const configPath = join(dir, 'gitconfig');
  const { port } = server.address() as AddressInfo;
  writeFileSync(configPath, `[url "http://127.0.0.1:${port}/"]\n\tinsteadOf = https://github.com/\n[http]\n\tproxy =\n`);

  const host: GitHost = {
    configPath,
    token: null,
    down: false,
    stalled: false,
    requests: 0,
    commit(repo, files, branch = 'main', from = 'HEAD') {
      const work = join(dir, 'authors', repo);
      if (!existsAsRepo(work)) {
        mkdirSync(work, { recursive: true });
        git(work, 'init', '-q', '-b', branch);
        mkdirSync(bareOf(repo), { recursive: true });
        git(bareOf(repo), 'init', '-q', '--bare', '-b', branch);
        git(bareOf(repo), 'config', 'http.receivepack', 'true');
      }
      git(work, 'checkout', '-q', '-B', branch, ...(from === 'HEAD' ? [] : [from]));
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(work, path)), { recursive: true });
        writeFileSync(join(work, path), content);
      }
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', 'change');
      git(work, 'push', '-q', bareOf(repo), `${branch}:${branch}`);
      return git(work, 'rev-parse', 'HEAD');
    },
    git: (repo, ...args) => git(bareOf(repo), ...args),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return host;
}

function letsIn(token: NonNullable<GitHost['token']>, authorization = ''): boolean {
  const [user, password] = Buffer.from(authorization.replace(/^Basic /, ''), 'base64').toString().split(':');
  return user === 'x-access-token' && password !== undefined && (typeof token === 'string' ? password === token : token(password));
}

function existsAsRepo(dir: string): boolean {
  try {
    return execFileSync('git', ['--git-dir', join(dir, '.git'), 'rev-parse', '--git-dir'], { stdio: 'pipe' }).length > 0;
  } catch {
    return false;
  }
}

/** Hand one request to `git http-backend`, the CGI program git ships for this. */
function serveGit(root: string, req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url!, 'http://git');
  const backend = spawn('git', ['http-backend'], {
    env: {
      PATH: process.env['PATH'],
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      REQUEST_METHOD: req.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
      GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      REMOTE_USER: 'x-access-token',
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  req.pipe(backend.stdin);
  const chunks: Buffer[] = [];
  backend.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  backend.on('close', () => {
    const answer = Buffer.concat(chunks);
    const split = answer.indexOf('\r\n\r\n');
    const headers = answer.subarray(0, split).toString().split('\r\n').map((line) => line.split(/:\s*/, 2) as [string, string]);
    const status = headers.find(([name]) => name.toLowerCase() === 'status')?.[1];
    res.writeHead(Number(status?.slice(0, 3) ?? 200), Object.fromEntries(headers.filter(([name]) => name.toLowerCase() !== 'status')));
    res.end(answer.subarray(split + 4));
  });
}
