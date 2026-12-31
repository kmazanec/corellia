/**
 * The names of the test cases a file defines, read from source text. A skipped case
 * guards nothing, so it is not counted: skipping a case shows up as removing it.
 */

import { jsViews, skipBalanced, skipSpace } from './js-source.js';
import { isJsSource } from './file-kinds.js';

/**
 * Case names in file order, repeats kept. Null for a language with no scanner here,
 * so that a caller can tell "no cases" from "not counted".
 */
export function testCases(path: string, source: string): string[] | null {
  if (isJsSource(path)) return jsCases(source);
  // A stack of decorators is read from its first line only, not again from each line in it.
  if (/\.py$/i.test(path)) return declaredCases(source, /^(?<!^[ \t]*@[^\n]*\n)(?<head>[ \t]*(?:@[^\n]*\n[ \t]*)*)(?:async\s+)?def\s+(?<name>test\w*)\s*\(/gm);
  if (/\.go$/i.test(path)) return declaredCases(source, /^(?<head>)func\s+(?<name>Test[A-Z_]\w*)\s*\(/gm);
  return null;
}

const JS_CASE = /(?<![\w$.])(describe|suite|context|it|test|specify|xit|xtest|xdescribe)((?:\s*\.\s*[A-Za-z]+)*)\s*(?=[(`])/g;
const SUITES = new Set(['describe', 'suite', 'context', 'xdescribe']);
/** Modifiers that keep a call a case. `test.step` or `test.beforeEach` is something else. */
const CASE_MODIFIERS = new Set(['only', 'concurrent', 'sequential', 'each', 'for', 'fails', 'failing', 'skipIf', 'runIf']);
const SKIP_MODIFIERS = new Set(['skip', 'todo', 'fixme']);
/** Modifiers called with arguments before the case's own: `it.each(rows)(name, fn)`. */
const CURRIED = new Set(['each', 'for', 'skipIf', 'runIf']);

function jsCases(source: string): string[] {
  const { code, skeleton } = jsViews(source);
  const cases: string[] = [];
  let skippedUntil = 0;

  for (const match of skeleton.matchAll(JS_CASE)) {
    const callee = match[1]!;
    const modifiers = match[2]!.split('.').map((part) => part.trim()).filter(Boolean);
    let open = match.index + match[0].length;
    if (modifiers.some((modifier) => CURRIED.has(modifier))) {
      open = skipSpace(skeleton, skeleton[open] === '`' ? skeleton.indexOf('`', open + 1) + 1 : skipBalanced(skeleton, open));
    }
    if (skeleton[open] !== '(' || match.index < skippedUntil) continue;

    const skipped = callee.startsWith('x') || modifiers.some((modifier) => SKIP_MODIFIERS.has(modifier));
    const isSuite = SUITES.has(callee) || modifiers.includes('describe');
    if (skipped) skippedUntil = isSuite ? skipBalanced(skeleton, open) : skippedUntil;
    if (skipped || isSuite || modifiers.some((modifier) => !CASE_MODIFIERS.has(modifier))) continue;

    const name = firstArgument(code, skeleton, open + 1);
    if (name !== '') cases.push(name);
  }
  return cases;
}

/** A literal's text, or the expression as written when the name is computed. */
function firstArgument(code: string, skeleton: string, from: number): string {
  const start = skipSpace(skeleton, from);
  const quote = skeleton[start]!;
  if (quote === '"' || quote === "'") return code.slice(start + 1, skeleton.indexOf(quote, start + 1)).replace(/\\(.)/g, '$1');
  let end = start;
  while (end < skeleton.length && skeleton[end] !== ',' && skeleton[end] !== ')') {
    end = '([{'.includes(skeleton[end]!) ? skipBalanced(skeleton, end) : end + 1;
  }
  return code.slice(start, end).replace(/^`|`$/g, '').replace(/\s+/g, ' ').trim();
}

function declaredCases(source: string, pattern: RegExp): string[] {
  return [...source.matchAll(pattern)]
    .filter((match) => !/@(?:[\w.]*\.)?skip\b(?!if)/i.test(match.groups!['head']!))
    .map((match) => match.groups!['name']!);
}
