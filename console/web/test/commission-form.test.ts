import { describe, expect, it } from 'vitest';

import { externalNeedsProblem } from '../../server/src/factory';
import { commissionable } from '../src/lib/commissionable';
import { externalNeeds, inFormTerms, NOTHING_OUTSIDE } from '../src/lib/outside-needs';

describe('externalNeeds', () => {
  it('is absent when nothing was filled in', () => {
    expect(externalNeeds(NOTHING_OUTSIDE)).toBeUndefined();
    expect(externalNeeds({ hosts: '  ', files: [{ key: 1, url: '', path: ' ', sha256: '' }], facts: [{ key: 1, id: '', question: '', sources: '' }] })).toBeUndefined();
  });

  it('turns the rows into what the factory accepts', () => {
    const needs = externalNeeds({
      hosts: 'cdn.example.com, example.org',
      files: [{ key: 1, url: ' https://example.com/f.pdf ', path: 'assets/f.pdf', sha256: '' }, { key: 2, url: 'https://example.com/g.pdf', path: 'assets/g.pdf', sha256: 'ab'.repeat(32) }],
      facts: [{ key: 1, id: 'rate', question: 'What is the rate?', sources: 'https://a.example/ https://b.example/' }, { key: 2, id: 'cap', question: 'What is the cap?', sources: '' }],
    });
    expect(needs).toEqual({
      hosts: ['cdn.example.com', 'example.org'],
      assets: [{ url: 'https://example.com/f.pdf', path: 'assets/f.pdf' }, { url: 'https://example.com/g.pdf', path: 'assets/g.pdf', sha256: 'ab'.repeat(32) }],
      facts: [{ id: 'rate', question: 'What is the rate?', sources: ['https://a.example/', 'https://b.example/'] }, { id: 'cap', question: 'What is the cap?' }],
    });
    expect(externalNeedsProblem(needs)).toBeNull();
  });

  it('sends a half-filled row, so the factory can say what is missing', () => {
    const needs = externalNeeds({ ...NOTHING_OUTSIDE, files: [{ key: 1, url: '', path: 'assets/f.pdf', sha256: '' }] });
    expect(inFormTerms(externalNeedsProblem(needs)!)).toBe('File 1: url must be an https:// URL');
  });

  it('leaves any other refusal as the control plane worded it', () => {
    expect(inFormTerms('no registered worker serves acme/widgets')).toBe('no registered worker serves acme/widgets');
  });
});

describe('commissionable', () => {
  const row = (repo: string, permission?: 'read' | 'write' | 'admin') => ({ repo, workers: 1, alive: 1, busy: 0, ...(permission ? { permission } : {}) });
  const repos = [row('*'), row('acme/read', 'read'), row('acme/write', 'write'), row('acme/admin', 'admin'), row('acme/unknown')];

  it('offers a person what they can write to', () => {
    expect(commissionable(repos, { factoryAdmin: false }).map((r) => r.repo)).toEqual(['acme/write', 'acme/admin']);
  });

  it('leaves out a repo that takes no jobs now', () => {
    const registered = (repo: string, status: 'ready' | 'disabled' | 'revoked') => ({ ...row(repo, 'admin'), registration: { orgId: '9', status, defaultBranch: 'main', ceilingUsd: null } });
    const all = [registered('acme/on', 'ready'), registered('acme/off', 'disabled'), registered('acme/gone', 'revoked')];
    for (const factoryAdmin of [false, true]) expect(commissionable(all, { factoryAdmin }).map((r) => r.repo)).toEqual(['acme/on']);
  });

  it('offers a factory admin every repo a worker names', () => {
    expect(commissionable(repos, { factoryAdmin: true }).map((r) => r.repo)).toEqual(['acme/read', 'acme/write', 'acme/admin', 'acme/unknown']);
  });
});
