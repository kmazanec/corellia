import { describe, expect, it } from 'vitest';

import type { Viewer } from '../src/api/me';
import { orgStanding, repoStanding } from '../src/lib/standing';

const viewer = (role: string | null, factoryAdmin = false): Viewer => ({
  kind: 'user',
  user: { id: '1', login: 'ada' },
  factoryAdmin,
  orgs: role === null ? [] : [{ id: '9', login: 'acme', accountType: 'Organization', status: 'active', role: role as 'member' }],
});

describe('orgStanding', () => {
  it('lets an admin settle things, a member see them, and a factory admin do both anywhere', () => {
    expect(orgStanding(viewer('admin'), '9')).toMatchObject({ runsOrg: true, belongs: true, factoryAdmin: false });
    expect(orgStanding(viewer('member'), '9')).toMatchObject({ runsOrg: false, belongs: true });
    expect(orgStanding(viewer(null, true), '9')).toMatchObject({ runsOrg: true, belongs: true, factoryAdmin: true });
  });

  it('gives a role it does not know, or none, nothing', () => {
    for (const role of ['collaborator', 'owner', '', null]) expect(orgStanding(viewer(role), '9'), String(role)).toMatchObject({ runsOrg: false, belongs: false, factoryAdmin: false });
  });

  it('does not carry a role over to another org', () => {
    expect(orgStanding(viewer('admin'), '10')).toMatchObject({ runsOrg: false, belongs: false });
  });
});

describe('repoStanding', () => {
  it('follows the permission on GitHub, and a factory admin past it', () => {
    expect(repoStanding(viewer('admin'), undefined)).toEqual({ writes: false, runsRepo: false });
    expect(repoStanding(viewer('admin'), 'read')).toEqual({ writes: false, runsRepo: false });
    expect(repoStanding(viewer('member'), 'write')).toEqual({ writes: true, runsRepo: false });
    expect(repoStanding(viewer(null), 'admin')).toEqual({ writes: true, runsRepo: true });
    expect(repoStanding(viewer(null, true), undefined)).toEqual({ writes: true, runsRepo: true });
  });
});
