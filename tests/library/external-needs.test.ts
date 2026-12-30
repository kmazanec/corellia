import { describe, expect, it } from 'vitest';
import {
  declaredAssets,
  declaredFacts,
  externalNeedsProblem,
  specWithExternalFacts,
  specWithExternalNeeds,
} from '../../src/library/external-needs.js';

const FORM = { url: 'https://www.irs.gov/pub/f1040.pdf', path: 'public/f1040.pdf' };
const DEDUCTION = { id: 'standard-deduction-2025', question: 'What is it for a single filer in 2025?' };

describe('externalNeedsProblem', () => {
  it('accepts a complete declaration and an empty one', () => {
    expect(externalNeedsProblem({})).toBeNull();
    expect(
      externalNeedsProblem({
        hosts: ['example.com', 'files.example.com:8443'],
        assets: [FORM, { ...FORM, path: 'public/other.pdf', sha256: 'a'.repeat(64) }],
        facts: [DEDUCTION, { ...DEDUCTION, id: 'other', sources: ['https://www.irs.gov/taxtopics'] }],
      }),
    ).toBeNull();
  });

  it.each([
    ['not an object', [], 'must be an object'],
    ['an unknown field', { urls: [] }, 'unknown field "urls"'],
    ['a wildcard host', { hosts: ['*.example.com'] }, 'external.hosts[0]'],
    ['a host given as a URL', { hosts: ['https://example.com'] }, 'external.hosts[0]'],
    ['a bare name with no domain', { hosts: ['localhost'] }, 'external.hosts[0]'],
    ['plain http', { assets: [{ ...FORM, url: 'http://example.com/a.pdf' }] }, 'https:// URL'],
    ['credentials in a URL', { assets: [{ ...FORM, url: 'https://u:p@example.com/a.pdf' }] }, 'must not carry'],
    ['a signed URL', { assets: [{ ...FORM, url: 'https://example.com/a?token=abc' }] }, 'must not carry'],
    ['a path outside the repo', { assets: [{ ...FORM, path: '../a.pdf' }] }, 'in-bounds'],
    ['an absolute path', { assets: [{ ...FORM, path: '/etc/a.pdf' }] }, 'in-bounds'],
    ['a malformed digest', { assets: [{ ...FORM, sha256: 'abc' }] }, 'sha256'],
    ['one path twice', { assets: [FORM, { ...FORM, path: './public/f1040.pdf' }] }, 'twice'],
    ['an id that is not kebab-case', { facts: [{ ...DEDUCTION, id: 'Standard Deduction' }] }, 'kebab-case'],
    ['a fact with no question', { facts: [{ id: 'x', question: ' ' }] }, 'question'],
    ['one fact twice', { facts: [DEDUCTION, DEDUCTION] }, 'twice'],
  ])('refuses %s', (_name, value, expected) => {
    expect(externalNeedsProblem(value)).toContain(expected);
  });

  it('does not repeat a credential in the refusal', () => {
    const problem = externalNeedsProblem({ assets: [{ ...FORM, url: 'https://u:hunter2@example.com/a.pdf' }] });
    expect(problem).not.toContain('hunter2');
  });
});

describe('a goal spec that declares needs', () => {
  it('is held to the same shapes', () => {
    expect(specWithExternalNeeds({ externalAssets: [FORM], externalFacts: [DEDUCTION] })).toBeNull();
    expect(specWithExternalNeeds({ description: 'no needs' })).toBeNull();
    expect(specWithExternalNeeds({ externalFacts: [{ id: 'x' }] })).toContain('externalFacts[0]');
    expect(specWithExternalNeeds({ externalAssets: 'f1040.pdf' })).toContain('must be a list');
  });

  it('refuses a file on a child whose type cannot download one', () => {
    expect(specWithExternalFacts({ externalFacts: [DEDUCTION] })).toBeNull();
    expect(specWithExternalFacts({ externalAssets: [FORM] })).toContain('implement child');
  });

  it('reads back only well-formed entries', () => {
    const spec = { externalAssets: [FORM, { url: 'nope' }], externalFacts: [DEDUCTION, 'nope'] };
    expect(declaredAssets(spec)).toEqual([FORM]);
    expect(declaredFacts(spec)).toEqual([DEDUCTION]);
    expect(declaredFacts('free text')).toEqual([]);
  });
});
