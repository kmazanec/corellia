/**
 * The gate on a deploy kit. Each case breaks one rule of a kit that otherwise
 * passes, and the script-safety cases assert the script is never executed.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deployKitChecks } from '../../../src/library/deploy-kit/checks.js';
import { deploySpecInput } from '../../../src/library/deploy-kit/spec.js';
import { networkCommandBlock } from '../../../src/library/script-runner.js';
import { starterTypes } from '../../../src/library/starter-types.js';
import { makeGoal } from '../../engine/stubs.js';
import { recordChildEnv } from '../../support/child-env.js';
import { CHECKLIST, CONFIG, DEPLOY_SPEC, SCRIPT } from './kit-fixture.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const goal = makeGoal({ type: 'prepare-deploy', spec: DEPLOY_SPEC });
const APP = { 'src/server.ts': 'listen(process.env.PORT);\nuse(process.env["API_TOKEN"]);\n' };
const { configPath, scriptPath, checklistPath } = DEPLOY_SPEC;

function worktree(files: Record<string, string | null>): string {
  const root = mkdtempSync(join(tmpdir(), 'corellia-deploy-kit-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  const kit = { ...APP, [configPath]: CONFIG, [scriptPath]: SCRIPT, [checklistPath]: CHECKLIST, ...files };
  for (const [path, content] of Object.entries(kit)) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** The failures of the whole gate over a kit with `files` changed, by check name. */
async function failures(files: Record<string, string | null> = {}): Promise<Record<string, string>> {
  const root = worktree(files);
  const failed: Record<string, string> = {};
  for (const check of deployKitChecks) {
    const result = await check.run(goal, null, { sandboxRoot: root });
    if (!result.ok) failed[check.name] = result.detail;
  }
  return failed;
}

describe('deploy kit gate', () => {
  it('passes a complete kit', async () => {
    expect(await failures()).toEqual({});
  });

  it('names a file that was not written', async () => {
    const failed = await failures({ [checklistPath]: null });
    expect(Object.keys(failed)).toHaveLength(deployKitChecks.length);
    expect(failed['deploy-config-parses']).toContain(checklistPath);
  });

  it('rejects a config that does not parse', async () => {
    expect(await failures({ [configPath]: 'services:\n  - a: 1\n   b: 2\n' })).toMatchObject({
      'deploy-config-parses': expect.stringMatching(/line 3/),
    });
    expect(Object.keys(await failures({ [configPath]: '# nothing\n' }))).toEqual(['deploy-config-parses']);
  });

  it('rejects a script bash cannot parse', async () => {
    expect(await failures({ [scriptPath]: SCRIPT.replace('\ndone\n', '\n') })).toMatchObject({
      'deploy-script-parses': expect.stringMatching(/syntax error \(line \d+\)/),
    });
  });

  it('never runs the script, however it is written', async () => {
    const marker = join(tmpdir(), `corellia-ran-${process.pid}`);
    const failed = await failures({ [scriptPath]: `touch ${marker}\n${SCRIPT}` });
    expect(failed).toHaveProperty('deploy-script-guarded');
    expect(existsSync(marker)).toBe(false);
  });

  it.each(['package.json', '.github/workflows/ci.yml', 'tests/deploy.test.ts', 'Dockerfile'])(
    'rejects a kit when %s passes the confirmation itself',
    async (path) => {
      const failed = await failures({ [path]: 'bash scripts/deploy.sh --confirm-deploy' });
      expect(failed).toEqual({ 'deploy-script-guarded': expect.stringContaining(path) });
    },
  );

  it('rejects a script with no health check', async () => {
    const script = SCRIPT.slice(0, SCRIPT.indexOf('for attempt'));
    expect(Object.keys(await failures({ [scriptPath]: script }))).toEqual(['deploy-script-proves-health']);
  });

  it('requires the checklist to list what the app and the script read', async () => {
    const failed = await failures({
      'src/db.ts': 'connect(process.env.DATABASE_URL);',
      'tests/db.test.ts': 'process.env.ONLY_IN_TESTS;',
      [checklistPath]: CHECKLIST.replace(/APP_URL/g, 'the url'),
    });
    expect(failed['deploy-checklist-lists-env']).toMatch(/does not list: APP_URL, DATABASE_URL\./);
  });

  it('requires the checklist to name a file that reads the environment by a computed name', async () => {
    const files = { 'src/env.ts': 'export const read = (name: string) => process.env[name];' };
    expect((await failures(files))['deploy-checklist-lists-env']).toContain('src/env.ts');
    const named = { ...files, [checklistPath]: `${CHECKLIST}\n\`src/env.ts\` looks up feature flags by name.\n` };
    expect(await failures(named)).toEqual({});
  });

  it('requires the one command and a rollback the reader can run', async () => {
    const without = async (from: string, to: string) =>
      (await failures({ [checklistPath]: CHECKLIST.replace(from, to) }))['deploy-checklist-actionable'];
    expect(await without('--confirm-deploy', '')).toMatch(/bash scripts\/deploy\.sh --confirm-deploy/);
    expect(await without('## Roll back', '## Later')).toMatch(/Roll back/);
    expect(await without('Run `host-cli rollback shop`.', 'Undo it.')).toMatch(/Roll back/);
  });
});

describe('deploy kit gate — secrets', () => {
  // Assembled at runtime so no secret-shaped literal sits in the repo.
  const LEAKED = ['sk', 'live', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('_');

  it.each<[string, Record<string, string>]>([
    ['a literal beside its variable name in the config', {
      [configPath]: CONFIG.replace('sync: false', `value: ${LEAKED}`),
    }],
    ['a literal under a secret-named key', { [configPath]: `${CONFIG}dbPassword: ${LEAKED}\n` }],
    ['an export in the script', {
      [scriptPath]: SCRIPT.replace('host-cli deploy', `export API_TOKEN="${LEAKED}"\nhost-cli deploy`),
    }],
    ['a flag in the script', {
      [scriptPath]: SCRIPT.replace('host-cli deploy', `host-cli deploy --token ${LEAKED}`),
    }],
    ['a default baked into an expansion', {
      [scriptPath]: SCRIPT.replace('host-cli deploy', `API_TOKEN="\${API_TOKEN:-${LEAKED}}"\nhost-cli deploy`),
    }],
    ['a password in a URL', { [checklistPath]: `${CHECKLIST}\nUse postgres://shop:${LEAKED}@db/shop\n` }],
    ['a sample value in the checklist', { [checklistPath]: CHECKLIST.replace('<your token>', LEAKED) }],
  ])('rejects %s, without repeating the value', async (_label, files) => {
    const failed = await failures(files);
    expect(failed).toHaveProperty('deploy-kit-holds-no-secrets');
    expect(JSON.stringify(failed)).not.toContain(LEAKED);
  });

  it('does not repeat a secret that sits on a line the parsers reject', async () => {
    const failed = [
      await failures({ [scriptPath]: `${SCRIPT}\nif [ "${LEAKED}" = (\n` }),
      await failures({ [configPath]: `${CONFIG}\ttoken: ${LEAKED}\n` }),
      await failures({ [configPath]: `${CONFIG}token: "${LEAKED}\n` }),
    ];
    for (const failure of failed) expect(Object.keys(failure).length).toBeGreaterThan(0);
    expect(JSON.stringify(failed)).not.toContain(LEAKED);
  });
});

describe('deploy kit gate — child processes', () => {
  it.each(['bash', 'git'])('passes no factory secret to %s', async (command) => {
    const root = worktree({});
    const seen = recordChildEnv(command, { FRONT_DOOR_TOKEN: 'hunter2-token' }, cleanups);
    for (const check of deployKitChecks) await check.run(goal, null, { sandboxRoot: root });
    const env = readFileSync(seen, 'utf-8');
    expect(env).toContain('PATH=');
    expect(env).not.toContain('hunter2-token');
  });
});

describe('prepare-deploy holds no way to deploy', () => {
  it('has file grants only', () => {
    const def = starterTypes().find((type) => type.name === 'prepare-deploy');
    expect(def?.grants).toEqual(['fs.read', 'fs.write']);
  });

  it('and the shell other leaves hold refuses the confirmation', () => {
    expect(networkCommandBlock('bash scripts/deploy.sh --confirm-deploy')).toBe('--confirm-deploy');
    expect(networkCommandBlock('bash -n scripts/deploy.sh')).toBeNull();
  });
});

describe('deploySpecInput', () => {
  it('accepts the fixture and rejects each broken field', () => {
    expect(deploySpecInput(DEPLOY_SPEC)).toBeNull();
    expect(deploySpecInput({ ...DEPLOY_SPEC, target: '' })).toMatch(/target/);
    expect(deploySpecInput({ ...DEPLOY_SPEC, configPath: 'deploy.ini' })).toMatch(/configPath/);
    expect(deploySpecInput({ ...DEPLOY_SPEC, scriptPath: '../deploy.sh' })).toMatch(/scriptPath/);
    expect(deploySpecInput({ ...DEPLOY_SPEC, checklistPath: 'x.txt' })).toMatch(/checklistPath/);
    expect(deploySpecInput({ ...DEPLOY_SPEC, healthPath: 'healthz' })).toMatch(/healthPath/);
  });
});
