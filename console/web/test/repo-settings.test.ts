import { describe, expect, it } from 'vitest';

import { validateDeclaredCaptures } from '../../server/src/factory';
import { ConfigureRepoRequest } from '../../server/src/api/settings-schemas';
import type { RegisteredRepo, RepoChange } from '../src/api/repos';
import { draftOf, fieldId, NEW_CAPTURE, repoChange, type CaptureRow, type RepoDraft } from '../src/lib/repo-settings';

const CAPTURES: RegisteredRepo['declaredCaptures'] = {
  report: { kind: 'render-document', file: 'docs/report.md', renderScript: 'render', outputPath: 'out/report.pdf', timeoutMs: 90_000 },
  shot: { kind: 'screenshot-ui', screenshotMode: 'script', startScript: 'shoot', port: 4173, route: '/home', outputPath: 'out/shot.png' },
  served: { kind: 'screenshot-ui', screenshotMode: 'built-in', startScript: 'serve', port: 4173, route: '/', outputPath: 'out/served.png', waitForMs: 1500 },
  files: { kind: 'screenshot-ui', screenshotMode: 'built-in', staticDir: 'dist', route: '/', outputPath: 'out/files.png' },
  whole: { kind: 'screenshot-ui', screenshotMode: 'built-in', route: '/', outputPath: 'out/whole.png', waitForMs: 0 },
  health: { kind: 'drive-endpoint', startScript: 'serve', port: 8080, method: 'POST', path: '/health', outputPath: 'out/health.json' },
};

const REPO = {
  slug: 'acme/widgets',
  defaultBranch: 'trunk',
  defaultBranchPinned: false,
  ceilingUsd: 5,
  followPullRequests: true,
  declaredScripts: { render: 'npm-script:render', shoot: 'scripts/shoot.mjs', serve: 'make:serve' },
  declaredCaptures: CAPTURES,
} as unknown as RegisteredRepo;

const draft = (over: Partial<RepoDraft> = {}): RepoDraft => ({ ...draftOf(REPO), ...over });

/** The change a draft makes, once checked against what the control plane would take. */
function change(next: RepoDraft, repo = REPO): RepoChange {
  const outcome = repoChange(repo, next);
  if (!('change' in outcome)) throw new Error(JSON.stringify(outcome.errors));
  expect(ConfigureRepoRequest.safeParse(outcome.change).error).toBeUndefined();
  return outcome.change;
}
const errors = (next: RepoDraft) => {
  const outcome = repoChange(REPO, next);
  return 'errors' in outcome ? outcome.errors : {};
};

describe('repoChange', () => {
  it('sends nothing for a form nobody changed', () => {
    expect(change(draft())).toEqual({});
  });

  it('sends only the settings that were changed, so that another change is not undone', () => {
    expect(change(draft({ ceiling: '7.50' }))).toEqual({ ceilingUsd: 7.5 });
    expect(change(draft({ ceiling: '' }))).toEqual({ ceilingUsd: null });
    expect(change(draft({ branch: ' release/2 ' }))).toEqual({ defaultBranch: 'release/2' });
    expect(change(draft({ followPullRequests: false }))).toEqual({ followPullRequests: false });
  });

  it('follows GitHub again once a chosen branch is cleared', () => {
    const pinned = { ...REPO, defaultBranch: 'release', defaultBranchPinned: true };
    expect(draftOf(pinned).branch).toBe('release');
    expect(change({ ...draftOf(pinned), branch: '' }, pinned)).toEqual({ defaultBranch: null });
  });

  it('sends every script when one is added, and drops a row left blank', () => {
    const rows = [...draft().scripts, { key: 9, name: ' test ', entry: ' npm-script:test ' }, { key: 10, name: '', entry: ' ' }];
    expect(change(draft({ scripts: rows }))).toEqual({ declaredScripts: { ...REPO.declaredScripts, test: 'npm-script:test' } });
  });

  it('keeps each kind of capture as it was when another is removed', () => {
    const { report: _gone, ...rest } = CAPTURES;
    const sent = change(draft({ captures: draft().captures.filter((row) => row.name !== 'report') }));
    expect(sent).toEqual({ declaredCaptures: rest });
    expect(validateDeclaredCaptures(sent.declaredCaptures as never, new Set(Object.keys(REPO.declaredScripts)))).toBeNull();
  });

  it('reads a capture that names no mode as one a script takes', () => {
    const { screenshotMode: _unsaid, ...shot } = CAPTURES['shot'] as { screenshotMode: string };
    expect(draftOf({ ...REPO, declaredCaptures: { shot } } as unknown as RegisteredRepo).captures[0]).toMatchObject({ shape: 'page-by-script', script: 'shoot', port: '4173' });
  });

  it('sends only the fields a capture of its kind has, whatever was typed for another kind', () => {
    const row: CaptureRow = { ...NEW_CAPTURE, key: 9, name: 'home', shape: 'page-static', script: 'gone', port: '99999', file: 'x.md', staticDir: 'dist', outputPath: 'out/home.png' };
    expect(change(draft({ captures: [row] }))).toEqual({ declaredCaptures: { home: { kind: 'screenshot-ui', screenshotMode: 'built-in', staticDir: 'dist', route: '/', outputPath: 'out/home.png' } } });
  });
});

describe('what is wrong with the form', () => {
  const capture = (over: Partial<CaptureRow>): RepoDraft => draft({ captures: [{ ...NEW_CAPTURE, key: 1, name: 'page', script: 'serve', file: 'a.md', port: '80', outputPath: 'out/a', ...over }] });

  it('is said of the field it is wrong in', () => {
    expect(errors(draft({ ceiling: 'lots' }))).toEqual({ ceiling: expect.stringContaining('dollars') as string });
    expect(errors(draft({ ceiling: '0' }))).toHaveProperty('ceiling');
    expect(errors(capture({ outputPath: ' ' }))).toEqual({ [fieldId('capture', 1, 'outputPath')]: 'Fill this in.' });
    expect(errors(capture({ shape: 'endpoint', port: '0' }))).toHaveProperty([fieldId('capture', 1, 'port')]);
    expect(errors(capture({ timeoutSeconds: '0' }))).toHaveProperty([fieldId('capture', 1, 'timeoutSeconds')]);
    expect(errors(capture({ shape: 'page-static', waitSeconds: 'a while' }))).toHaveProperty([fieldId('capture', 1, 'waitSeconds')]);
  });

  it('includes two of one name, where the second would replace the first', () => {
    const rows = [{ key: 1, name: 'test', entry: 'make:a' }, { key: 2, name: ' test', entry: 'make:b' }];
    expect(errors(draft({ scripts: rows, captures: [] }))).toEqual({ [fieldId('script', 2, 'name')]: 'Another script is called test.' });
  });

  it('includes a script with no name, and a capture whose script is gone', () => {
    expect(errors(draft({ scripts: [{ key: 3, name: '', entry: 'make:a' }], captures: [] }))).toEqual({ [fieldId('script', 3, 'name')]: 'Name this script.' });
    expect(errors(draft({ scripts: draft().scripts.filter((row) => row.name !== 'render') }))).toEqual({ [fieldId('capture', 1, 'script')]: 'No script above is called render.' });
  });
});
