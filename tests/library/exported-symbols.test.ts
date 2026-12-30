import { describe, it, expect } from 'vitest';
import { exportedSymbols } from '../../src/library/exported-symbols.js';

function symbols(source: string): Record<string, string> {
  return Object.fromEntries(exportedSymbols(source));
}

describe('exportedSymbols', () => {
  it('reads each kind of declaration with the part a caller depends on', () => {
    expect(
      symbols(`
export async function load(path: string, opts: { deep?: boolean } = {}): Promise<{ text: string }> {
  return read(path);
}
export abstract class Store<T> extends Base<{ id: T }> implements Closable {
  close() {}
}
export interface Row { id: string }
export type Key = 'a' | 'b';
export enum Color { Red, Green }
export const LIMIT = 5, NAMES: Map<string, number> = new Map<string, number>();
export const pick = (row: Row, key: Key): string => row[key];
export default function main(argv: string[]) { run(argv); }
`),
    ).toEqual({
      load: 'async function load(path: string, opts: {deep?: boolean} = {}): Promise<{text: string}>',
      Store: 'abstract class Store<T> extends Base<{id: T}> implements Closable',
      Row: 'interface Row {id: string}',
      Key: "type Key = 'a' | 'b'",
      Color: 'enum Color {Red, Green}',
      LIMIT: 'const LIMIT',
      NAMES: 'const NAMES: Map<string, number>',
      pick: 'const pick = (row: Row, key: Key): string =>',
      default: 'function main(argv: string[])',
    });
  });

  it('follows export lists to the local declaration, and names re-exports', () => {
    expect(
      symbols(`
function helper(a: number): number { return a; }
export { helper as compute };
export { parse, type Options as ParseOptions } from './parse.js';
export * from './types.js';
export * as shapes from './shapes.js';
`),
    ).toEqual({
      compute: 'function helper(a: number): number',
      parse: 'parse from ./parse.js',
      ParseOptions: 'Options from ./parse.js',
      '* from ./types.js': '* from ./types.js',
      shapes: '* from ./shapes.js',
    });
  });

  it('is not fooled by comments, strings, templates, regular expressions, or nested code', () => {
    expect(
      symbols(`
// export const commented = 1;
/* export function blocked() {} */
const text = "export const quoted = 1;";
const page = \`
export const templated = \${render({ a: '}' })};
\`;
const brace = /[{]/.test(text);
namespace Inner { export const nested = 1; }
export const real = brace;
`),
    ).toEqual({ real: 'const real' });
  });

  it('gives a reformatted signature the same text', () => {
    const inline = symbols("export function f(a: string, b: 'x'): void {}");
    const wrapped = symbols('export function f(\n  a: string, // first\n  b: "x",\n): void {}');
    expect(wrapped).toEqual(inline);
  });
});
