import { describe, expect, it } from 'vitest';
import { chunkFile, MAX_CHUNK_CHARS, MAX_CHUNK_LINES } from '../../src/library/semantic-search/chunks.js';

const place = (chunk: { startLine: number; endLine: number; label: string }): string =>
  `${chunk.startLine}-${chunk.endLine} ${chunk.label}`;

const bodyOf = (name: string, lines: number): string[] => [
  `export function ${name}(): void {`,
  ...Array.from({ length: lines - 2 }, (_, i) => `  step${name}${i}();`),
  '}',
];

describe('chunkFile — code', () => {
  it('makes a region of each declaration, with the comment above it', () => {
    const source = [
      "import { x } from './x.js';",
      '',
      '/** Adds things. */',
      ...bodyOf('add', 10),
      '',
      '// Takes things away.',
      ...bodyOf('subtract', 10),
      '',
    ].join('\n');

    expect(chunkFile('src/math.ts', source).map(place)).toEqual(['1-1 math.ts', '3-13 add', '15-25 subtract']);
  });

  it('puts neighbouring one-line declarations in one region', () => {
    const source = ['const A = 1;', 'const B = 2;', 'const C = 3;'].join('\n');
    expect(chunkFile('src/limits.ts', source).map(place)).toEqual(['1-3 A, B, C']);
  });

  it('cuts a long declaration, naming it on every piece', () => {
    const chunks = chunkFile('src/long.py', ['def reconcile():', ...Array(150).fill('    settle_one()')].join('\n'));
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.label === 'reconcile')).toBe(true);
    expect(chunks.every((chunk) => chunk.endLine - chunk.startLine < MAX_CHUNK_LINES)).toBe(true);
    expect(chunks[1]!.text.startsWith('reconcile\n')).toBe(true);
    expect(chunks.at(-1)!.endLine).toBe(151);
  });

  it('caps what is embedded but keys the whole region, so a change past the cap still shows', () => {
    const long = `const data = "${'a'.repeat(MAX_CHUNK_CHARS)}`;
    const [before] = chunkFile('src/data.ts', `${long}b"`);
    const [after] = chunkFile('src/data.ts', `${long}c"`);
    expect(before!.text).toBe(after!.text);
    expect(before!.text).toHaveLength(MAX_CHUNK_CHARS);
    expect(before!.key).not.toBe(after!.key);
  });

  it('keeps a region’s key when it moves, and changes it when its text does', () => {
    const add = bodyOf('add', 10).join('\n');
    const keyOf = (source: string): string => chunkFile('src/m.ts', source).find((c) => c.label === 'add')!.key;
    expect(keyOf(`${bodyOf('zero', 10).join('\n')}\n\n${add}`)).toBe(keyOf(add));
    expect(keyOf(add.replace('stepadd3', 'stepadd99'))).not.toBe(keyOf(add));
  });
});

describe('chunkFile — documents and other text', () => {
  it('makes a region of each headed section, labelled with its trail', () => {
    const doc = [
      '---', 'title: Guide', '---', '',
      '# Guide', '', '## Install', 'Run it.', '', '```sh', '# not a heading', '```', '',
      '## Use', 'Use it.', '### Daily', 'Every day.',
    ].join('\n');
    expect(chunkFile('docs/guide.md', doc).map(place)).toEqual([
      '1-3 guide.md',
      '5-12 Guide > Install',
      '14-15 Guide > Use',
      '16-17 Guide > Use > Daily',
    ]);
  });

  it('falls back to runs of lines, and yields nothing for an empty file', () => {
    const rows = Array.from({ length: 100 }, (_, i) => `row ${i}`).join('\n');
    expect(chunkFile('data/rows.txt', rows).map(place)).toEqual(['1-60 rows.txt', '61-100 rows.txt']);
    expect(chunkFile('src/empty.ts', '\n\n')).toEqual([]);
  });
});
