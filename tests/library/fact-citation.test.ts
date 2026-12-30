import { describe, expect, it } from 'vitest';
import type { RetrievedPage } from '../../src/contract/external-evidence.js';
import { carriesValue, statesValue } from '../../src/library/cited-values.js';
import { factCitationVerified, groundFactInput, sealFact } from '../../src/library/fact-citation.js';
import { makeGoal, textArtifact } from '../engine/stubs.js';

const URL_CITED = 'https://www.irs.gov/newsroom/2025';
const PASSAGE = 'For single taxpayers the standard deduction rises to $15,750 for 2025.';
const GOAL = makeGoal({
  id: 'look-up',
  type: 'ground-fact',
  spec: { id: 'standard-deduction-2025', question: 'What is it for a single filer in 2025?' },
});
const DRAFT = {
  id: 'standard-deduction-2025',
  claim: 'The 2025 standard deduction for a single filer is $15,750.',
  value: '15750',
  source: { url: URL_CITED, excerpt: PASSAGE },
  confidence: 'high',
};

function page(overrides: Partial<RetrievedPage> = {}): RetrievedPage {
  return {
    url: URL_CITED,
    finalUrl: URL_CITED,
    contentType: 'text/html',
    sha256: 'd'.repeat(64),
    retrievedAt: 1_000,
    text: `Tax year 2025\n${PASSAGE.replace(' the ', '\n   the ')}\nFor heads of household it is $23,625.`,
    truncated: false,
    ...overrides,
  };
}

function seal(draft: unknown, read: RetrievedPage | null = page()) {
  return sealFact(GOAL, textArtifact(JSON.stringify(draft)), { pageRead: () => read });
}

describe('sealFact', () => {
  it('stamps a real citation with the digest and time of the page the factory read', () => {
    const forged = { ...DRAFT, source: { ...DRAFT.source, sha256: 'made up', retrievedAt: 9 } };
    expect(seal(forged)).toEqual({
      ok: true,
      fact: {
        ...DRAFT,
        source: { url: URL_CITED, excerpt: PASSAGE, sha256: 'd'.repeat(64), retrievedAt: 1_000 },
      },
    });
  });

  it.each([
    ['a passage that is not on the page', { source: { url: URL_CITED, excerpt: 'It is $15,750 this year.' } }, 'does not appear'],
    ['a passage that states another value', { value: '23625' }, 'does not state the value'],
    ['a passage that is only the number', { source: { url: URL_CITED, excerpt: '$15,750' } }, 'only the value'],
    ['another fact than the one asked for', { id: 'something-else' }, 'this goal answers "standard-deduction-2025"'],
    ['a missing field', { claim: '' }, 'must have non-empty'],
    ['a claim that says far more than the value', { claim: 'And another thing. '.repeat(40) }, 'not one sentence'],
    ['a page-long excerpt', { source: { url: URL_CITED, excerpt: PASSAGE.repeat(20) } }, 'longer than'],
  ])('refuses %s', (_name, change, expected) => {
    const sealed = seal({ ...DRAFT, ...change });
    expect(sealed.ok ? 'sealed' : sealed.detail).toContain(expected);
  });

  it('refuses a page this goal never fetched', () => {
    const sealed = seal(DRAFT, null);
    expect(sealed.ok ? 'sealed' : sealed.detail).toContain('was not fetched by this goal');
  });

  it('never records a URL that carries a credential', () => {
    const signed = `${URL_CITED}?access_token=s3cret`;
    const redirected = seal(DRAFT, page({ finalUrl: signed }));
    expect(redirected.ok && redirected.fact.source.url).toBe(URL_CITED);

    const onlySigned = seal(DRAFT, page({ url: signed, finalUrl: signed }));
    expect(onlySigned.ok).toBe(false);
    expect(JSON.stringify(onlySigned)).not.toContain('s3cret');
  });

  it('is the gate of the goal type, and fails closed without a page record', async () => {
    const result = await factCitationVerified.run(GOAL, textArtifact(JSON.stringify(DRAFT)), {});
    expect(result.ok).toBe(false);
  });
});

describe('the ground-fact input', () => {
  it('needs an id and a question', () => {
    expect(groundFactInput(GOAL.spec)).toBeNull();
    expect(groundFactInput({ question: 'What?' })).toContain('kebab-case');
    expect(groundFactInput({ id: 'x' })).toContain('question');
  });
});

describe('reading a value in text', () => {
  it.each([
    ['$15,750', 'const DEDUCTION = 15_750;'],
    ['15750', 'the amount is $15,750.'],
    ['0.0765', 'rate = .0765 or 0.0765'],
    ['e-file', 'You must e-file the return'],
  ])('finds %s', (value, text) => {
    expect(statesValue(text, value)).toBe(true);
  });

  it.each([
    ['15750', 'const DEDUCTION = 157500;'],
    ['15750', 'version 1.15750'],
    ['5', 'const FIFTEEN = 15;'],
    ['file', 'profile'],
  ])('does not find %s inside something longer', (value, text) => {
    expect(statesValue(text, value)).toBe(false);
  });

  it('lets a product write a percentage as a fraction, but not a citation', () => {
    expect(carriesValue('const FICA = 0.0765;', '7.65%')).toBe(true);
    expect(statesValue('the rate is 0.0765', '7.65%')).toBe(false);
  });
});
