import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CheckContext } from '../../src/contract/goal-type.js';
import type { AcquiredAsset } from '../../src/contract/external-fact.js';
import type { KnownFact } from '../../src/contract/external-evidence.js';
import { processClean } from '../../src/library/checks.js';
import {
  commissionNeedResults,
  declaredAssetsVendored,
  declaredFactsCited,
} from '../../src/library/declared-needs-checks.js';
import { filesArtifact, makeGoal } from '../engine/stubs.js';

const FORM = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe]);
const DECLARED = { url: 'https://example.com/f1040.pdf', path: 'public/f1040.pdf' };
const RECORDED: AcquiredAsset = { ...DECLARED, sha256: sha256(FORM), bytes: FORM.length, contentType: 'application/pdf' };
const FACT: KnownFact = {
  standing: 'current',
  confirmedAt: 0,
  fact: {
    id: 'deduction',
    claim: 'It is $15,750.',
    value: '15750',
    source: { url: 'https://example.com/tax', sha256: 'd'.repeat(64), retrievedAt: 0, excerpt: 'It is $15,750.' },
    confidence: 'high',
  },
};

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'declared-needs-'));
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(join(root, 'public'));
  mkdirSync(join(root, 'src'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function context(known: { asset?: AcquiredAsset; fact?: KnownFact } = {}): CheckContext {
  return {
    sandboxRoot: root,
    external: {
      needs: {},
      pageRead: () => null,
      assetAt: async (path) => (path === known.asset?.path ? known.asset : null),
      factById: async (id) => (id === known.fact?.fact.id ? known.fact : null),
    },
  };
}

describe('a declared file', () => {
  const goal = makeGoal({ spec: { externalAssets: [DECLARED] }, scope: ['public/'] });
  const check = (ctx: CheckContext | undefined) => declaredAssetsVendored.run(goal, null, ctx);

  it('passes when it is there with the digest recorded for that URL', async () => {
    writeFileSync(join(root, DECLARED.path), FORM);
    expect(await check(context({ asset: RECORDED }))).toMatchObject({ ok: true });
  });

  it('fails when it is missing, hand-written, edited, or fetched from elsewhere', async () => {
    expect((await check(context())).detail).toContain('is missing');

    writeFileSync(join(root, DECLARED.path), FORM);
    expect((await check(context())).detail).toContain('no download of it');
    const elsewhere = { ...RECORDED, url: 'https://example.com/other.pdf' };
    expect((await check(context({ asset: elsewhere }))).detail).toContain('no download of it');

    writeFileSync(join(root, DECLARED.path), 'a stand-in');
    expect((await check(context({ asset: RECORDED }))).detail).toContain('was changed after it was downloaded');
  });

  it('needs only the bytes when the digest was declared', async () => {
    const pinned = makeGoal({ spec: { externalAssets: [{ ...DECLARED, sha256: sha256(FORM) }] } });
    writeFileSync(join(root, DECLARED.path), FORM);
    expect((await declaredAssetsVendored.run(pinned, null, context())).ok).toBe(true);
    writeFileSync(join(root, DECLARED.path), 'x');
    expect((await declaredAssetsVendored.run(pinned, null, context())).ok).toBe(false);
  });

  it('fails closed without a sandbox, and passes a goal that declares nothing', async () => {
    expect((await check(undefined)).ok).toBe(false);
    expect((await declaredAssetsVendored.run(makeGoal(), null, undefined)).ok).toBe(true);
  });
});

describe('a declared fact', () => {
  const goal = makeGoal({
    spec: { externalFacts: [{ id: 'deduction', question: 'How much?' }] },
    scope: ['src/'],
  });
  const using = filesArtifact([{ path: 'src/tax.ts', content: 'export const DEDUCTION = 15_750;' }]);

  it('passes when it is on record and its value is in the work', async () => {
    expect(await declaredFactsCited.run(goal, using, context({ fact: FACT }))).toMatchObject({ ok: true });
  });

  it('finds the value in an in-scope file the goal did not touch', async () => {
    writeFileSync(join(root, 'src/tax.ts'), 'export const DEDUCTION = 15750;');
    expect((await declaredFactsCited.run(goal, null, context({ fact: FACT }))).ok).toBe(true);
  });

  it('fails when nobody looked it up, even if a plausible value is there', async () => {
    const result = await declaredFactsCited.run(goal, using, context());
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('no recorded source');
  });

  it('fails when the work has another value', async () => {
    const recalled = filesArtifact([{ path: 'src/tax.ts', content: 'export const DEDUCTION = 14_600;' }]);
    const result = await declaredFactsCited.run(goal, recalled, context({ fact: FACT }));
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('no in-scope file contains that value');
  });

  it('fails when the source no longer supports it, and passes when the source is only out of reach', async () => {
    const changed = await declaredFactsCited.run(goal, using, context({ fact: { ...FACT, standing: 'changed' } }));
    expect(changed.ok).toBe(false);
    expect(changed.detail).toContain('no longer says');
    const offline = await declaredFactsCited.run(goal, using, context({ fact: { ...FACT, standing: 'unreachable' } }));
    expect(offline.ok).toBe(true);
  });
});

describe('what the commission declared', () => {
  it('gives one result per need, and none when nothing is declared', async () => {
    const goal = makeGoal({
      external: { assets: [DECLARED], facts: [{ id: 'deduction', question: 'How much?' }] },
    });
    writeFileSync(join(root, DECLARED.path), FORM);
    const results = await commissionNeedResults(goal, null, context({ asset: RECORDED }));
    expect(results.map(({ id, ok }) => ({ id, ok }))).toEqual([
      { id: 'external-asset:public/f1040.pdf', ok: true },
      { id: 'external-fact:deduction', ok: false },
    ]);
    expect(await commissionNeedResults(makeGoal(), null, context())).toEqual([]);
  });
});

describe('the process-language rule', () => {
  const text = 'Form F-1040 is filed per the plan.\n';
  const artifact = filesArtifact([{ path: 'public/notes.txt', content: text }]);
  const goal = makeGoal({ scope: ['public/'] });

  it('applies to what the factory wrote, not to an unmodified download', async () => {
    writeFileSync(join(root, 'public/notes.txt'), text);
    const asset = { ...RECORDED, path: 'public/notes.txt', sha256: sha256(Buffer.from(text)) };
    expect((await processClean.run(goal, artifact, context())).ok).toBe(false);
    expect((await processClean.run(goal, artifact, context({ asset }))).ok).toBe(true);
    expect((await processClean.run(goal, artifact, context({ asset: { ...asset, sha256: 'e'.repeat(64) } }))).ok).toBe(false);
  });
});
