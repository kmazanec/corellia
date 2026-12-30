/**
 * The names a TypeScript or JavaScript module exports, each with its signature, read
 * from source text without a parser.
 *
 * A signature is what a caller compiles against: a function's parameters and return
 * type, a class header, a whole interface, type, or enum, a constant's type or its
 * arrow function's parameters. Bodies, constant values, and class members are not
 * part of it. Other languages have no scanner here, and callers must say so rather
 * than report "no change".
 */

import { jsViews, skipBalanced, skipSpace, type JsViews } from './js-source.js';

export type ExportedSymbols = Map<string, string>;

const DECLARATION =
  /(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\b\s*\*?|class\b|interface\b|enum\b|const\s+enum\b|namespace\b|module\b|type\b(?=\s+[\w$]+\s*[=<])|const\b|let\b|var\b)\s*/y;
const NAME = /[\p{ID_Start}$_][\p{ID_Continue}$]*/uy;

export function exportedSymbols(source: string): ExportedSymbols {
  const views = jsViews(source);
  const exported: ExportedSymbols = new Map();
  const add = (name: string, signature: string): void => {
    const previous = exported.get(name);
    // Overloads, and a type and value that share a name, are one symbol to a caller.
    exported.set(name, previous === undefined ? signature : `${previous}; ${signature}`);
  };
  /** Where each top-level declaration starts, for `export { name }` further down. */
  const local = new Map<string, number>();
  const references: { exportedAs: string; name: string }[] = [];

  for (const start of topLevelStatements(views.skeleton)) {
    const exportKeyword = matchAt(/export\b\s*/y, views.skeleton, start);
    if (exportKeyword === null) {
      const name = declaredNameAt(views.skeleton, start);
      if (name !== null) local.set(name, start);
      readCommonJsExport(views, start, add);
      continue;
    }
    const at = start + exportKeyword[0].length;

    const star = matchAt(/(?:type\s+)?\*\s*(?:as\s+([\w$]+)\s+)?from\b\s*/y, views.skeleton, at);
    if (star !== null) {
      const from = moduleNameAt(views.code, at + star[0].length);
      add(star[1] ?? `* from ${from}`, `* from ${from}`);
      continue;
    }

    const list = matchAt(/(?:type\s+)?\{/y, views.skeleton, at);
    if (list !== null) {
      const open = at + list[0].length - 1;
      const close = skipBalanced(views.skeleton, open);
      const from = matchAt(/\s*from\b\s*/y, views.skeleton, close);
      for (const { name, exportedAs } of listedNames(views.code.slice(open + 1, close - 1))) {
        if (from === null) references.push({ exportedAs, name });
        else add(exportedAs, `${name} from ${moduleNameAt(views.code, close + from[0].length)}`);
      }
      continue;
    }

    const defaultKeyword = matchAt(/default\b\s*/y, views.skeleton, at);
    if (defaultKeyword !== null) {
      const valueAt = at + defaultKeyword[0].length;
      const [declared] = declarationsAt(views, valueAt);
      const identifier = matchAt(/([\w$]+)\s*(?:;|\n|$)/y, views.skeleton, valueAt);
      if (declared !== undefined) add('default', declared.signature);
      else if (identifier !== null) references.push({ exportedAs: 'default', name: identifier[1]! });
      else add('default', 'default');
      continue;
    }

    for (const { name, signature } of declarationsAt(views, at)) {
      local.set(name, at);
      add(name, signature);
    }
  }

  for (const { exportedAs, name } of references) {
    const start = local.get(name);
    const declared = start === undefined ? [] : declarationsAt(views, start);
    add(exportedAs, declared.find((declaration) => declaration.name === name)?.signature ?? name);
  }
  return exported;
}

/**
 * Where top-level statements can start: any keyword outside all brackets, and any at
 * column zero, so that one misread bracket cannot hide the rest of the file.
 */
function* topLevelStatements(skeleton: string): Generator<number> {
  const STATEMENT =
    /(?<![\w$.])(?:export|declare|abstract|async|function|class|interface|enum|namespace|module|type|const|let|var|exports)\b/g;
  let depth = 0;
  let scanned = 0;
  let resumeAt = 0;
  for (const match of skeleton.matchAll(STATEMENT)) {
    for (; scanned < match.index; scanned++) {
      const char = skeleton[scanned]!;
      if (char === '{' || char === '(' || char === '[') depth++;
      if (char === '}' || char === ')' || char === ']') depth--;
    }
    const atColumnZero = match.index === 0 || skeleton[match.index - 1] === '\n';
    if (match.index < resumeAt || (depth !== 0 && !atColumnZero)) continue;
    if (atColumnZero) depth = 0;
    yield match.index;
    // `export async function` is one statement, not three.
    const modifiers = matchAt(/(?:(?:export|default|declare|abstract|async|const)\s+)*[\w$]+/y, skeleton, match.index);
    resumeAt = match.index + (modifiers?.[0].length ?? 0);
  }
}

interface Declared {
  name: string;
  signature: string;
}

function declaredNameAt(skeleton: string, start: number): string | null {
  const keyword = matchAt(DECLARATION, skeleton, start);
  return keyword === null ? null : matchAt(NAME, skeleton, start + keyword[0].length)?.[0] ?? null;
}

function declarationsAt(views: JsViews, start: number): Declared[] {
  const { skeleton } = views;
  const keyword = matchAt(DECLARATION, skeleton, start);
  if (keyword === null) return [];
  const kind = keyword[1]!.replace(/\s+/g, ' ').trim();
  const nameAt = start + keyword[0].length;
  if (kind === 'const' || kind === 'let' || kind === 'var') return variables(views, nameAt, kind);

  const name = matchAt(NAME, skeleton, nameAt)?.[0] ?? '';
  const afterName = nameAt + name.length;
  const text = (end: number): string => normalize(views.code.slice(start, end));
  switch (kind) {
    case 'interface':
    case 'enum':
    case 'const enum': {
      const body = findAtDepthZero(skeleton, afterName, '{');
      return [{ name, signature: text(skipBalanced(skeleton, body)) }];
    }
    case 'type':
      return [{ name, signature: text(statementEnd(skeleton, afterName)) }];
    case 'class':
    case 'namespace':
    case 'module':
      return [{ name, signature: text(findAtDepthZero(skeleton, afterName, '{')) }];
    default:
      return [{ name, signature: text(functionHeaderEnd(skeleton, afterName)) }];
  }
}

/** `const a: T = 1, b = (x: number) => x` declares two names with their own signatures. */
function variables(views: JsViews, start: number, kind: string): Declared[] {
  const { code, skeleton } = views;
  const pattern = matchAt(/[{[]/y, skeleton, start);
  if (pattern !== null) {
    const names = listedNames(code.slice(start + 1, skipBalanced(skeleton, start) - 1).replace(/:/g, ' as '));
    return names.map(({ exportedAs }) => ({ name: exportedAs, signature: `${kind} ${exportedAs}` }));
  }

  const declared: Declared[] = [];
  const end = statementEnd(skeleton, start);
  let at = start;
  while (at < end) {
    const name = matchAt(NAME, skeleton, at)?.[0];
    if (name === undefined) break;
    const typeEnd = Math.min(findAtDepthZero(skeleton, at, ','), end);
    const equals = Math.min(findAtDepthZero(skeleton, at + name.length, '='), typeEnd);
    const headerEnd = arrowHeaderEnd(skeleton, equals + 1, end);
    const annotated = skeleton.slice(at + name.length, equals).trim() !== '';
    const signatureEnd = annotated ? equals : headerEnd ?? at + name.length;
    declared.push({ name, signature: normalize(`${kind} ${code.slice(at, signatureEnd)}`) });
    at = equals === typeEnd ? skipSpace(skeleton, typeEnd + 1) : nextDeclarator(skeleton, headerEnd ?? equals, end);
  }
  return declared;
}

/** Where the next `, name =` or `, name:` starts its name, or `end`. */
function nextDeclarator(skeleton: string, from: number, end: number): number {
  let comma = findAtDepthZero(skeleton, from, ',', true);
  while (comma < end) {
    const name = skipSpace(skeleton, comma + 1);
    // A comma between type arguments, as in `new Map<string, T>()`, is not followed by either.
    if (matchAt(/[\w$]+\s*[:=](?!=)/y, skeleton, name) !== null) return name;
    comma = findAtDepthZero(skeleton, comma + 1, ',', true);
  }
  return end;
}

/** The end of `(params): R =>` or `function (params): R`, when a value is a function. */
function arrowHeaderEnd(skeleton: string, from: number, limit: number): number | null {
  const start = skipSpace(skeleton, from);
  const keyword = matchAt(/(?:async\s+)?function\b\s*\*?\s*[\w$]*/y, skeleton, start);
  if (keyword !== null) return functionHeaderEnd(skeleton, start + keyword[0].length);
  const single = matchAt(/(?:async\s+)?[\w$]+\s*=>/y, skeleton, start);
  if (single !== null) return start + single[0].length;

  let at = skipSpace(skeleton, start + (matchAt(/async\b\s*/y, skeleton, start)?.[0].length ?? 0));
  if (skeleton[at] === '<') at = skipSpace(skeleton, skipBalanced(skeleton, at));
  if (skeleton[at] !== '(') return null;
  const arrow = skeleton.indexOf('=>', skipBalanced(skeleton, at));
  if (arrow === -1 || arrow >= limit) return null;
  // Only a return type may stand between the parameters and the arrow.
  return /^\s*(?::|$)/.test(skeleton.slice(skipBalanced(skeleton, at), arrow)) ? arrow + 2 : null;
}

/** The end of a function's parameters and return type, before its body. */
function functionHeaderEnd(skeleton: string, from: number): number {
  let at = skipSpace(skeleton, from);
  if (skeleton[at] === '<') at = skipSpace(skeleton, skipBalanced(skeleton, at));
  if (skeleton[at] === '(') at = skipBalanced(skeleton, at);
  const colon = skipSpace(skeleton, at);
  if (skeleton[colon] !== ':') return at;
  let end = colon + 1;
  while (end < skeleton.length) {
    const char = skeleton[end]!;
    if (char === ';') return end;
    if (char === '{' && !EXPECTS_TYPE.test(skeleton.slice(colon, end))) return end;
    if (char === '\n' && endsStatement(skeleton, colon, end)) return end;
    end = '({[<'.includes(char) ? skipBalanced(skeleton, end) : end + 1;
  }
  return end;
}

/** Text after which a `{` opens an object type rather than a body. */
const EXPECTS_TYPE = /(?:[:|&,(<[?]|=>|\b(?:extends|is|keyof|infer|asserts))\s*$/;

/** The end of a statement, with or without its semicolon. */
function statementEnd(skeleton: string, from: number): number {
  let at = from;
  while (at < skeleton.length) {
    const char = skeleton[at]!;
    if (char === ';') return at;
    if (char === '\n' && endsStatement(skeleton, from, at)) return at;
    // `<` is a comparison in expressions, so only brackets that must close are skipped.
    at = '({['.includes(char) ? skipBalanced(skeleton, at) : at + 1;
  }
  return at;
}

function endsStatement(skeleton: string, from: number, newline: number): boolean {
  let last = newline - 1;
  while (last >= from && /\s/.test(skeleton[last]!)) last--;
  const before = skeleton.slice(Math.max(from, last - 10), last + 1);
  if (before === '' || /(?:[=|&,<(:?+\-*/%!~^.]|=>|\b(?:extends|keyof|typeof|infer|as|is|new|await))$/.test(before)) return false;
  return !/^[|&?:=.[>)+\-*%,{]/.test(skeleton.slice(skipSpace(skeleton, newline)));
}

/** The next `target` outside every bracket, or the end of the text. */
function findAtDepthZero(skeleton: string, from: number, target: string, inExpression = false): number {
  const openers = inExpression ? '({[' : '({[<';
  let at = from;
  while (at < skeleton.length) {
    const char = skeleton[at]!;
    if (char === target && !(target === '=' && skeleton[at + 1] === '>')) return at;
    at = openers.includes(char) ? skipBalanced(skeleton, at) : at + 1;
  }
  return at;
}

function readCommonJsExport(views: JsViews, start: number, add: (name: string, signature: string) => void): void {
  const named = matchAt(/exports\.([\w$]+)\s*=(?!=)/y, views.skeleton, start);
  if (named !== null) add(named[1]!, `exports.${named[1]}`);
}

/** `a, type B, c as d` → each name and the name it is exported as. */
function listedNames(text: string): { name: string; exportedAs: string }[] {
  return text
    .split(',')
    .map((entry) => entry.replace(/=.*$/s, '').trim().replace(/^type\s+(?=[\w$])/, ''))
    .filter((entry) => entry !== '')
    .map((entry) => {
      const [name, alias] = entry.replace(/^\.\.\./, '').split(/\s+as\s+/);
      return { name: name!.trim(), exportedAs: (alias ?? name!).trim() };
    });
}

function moduleNameAt(code: string, at: number): string {
  return matchAt(/(["'])(.*?)\1/y, code, at)?.[2] ?? '?';
}

/** One spelling per signature, so reformatting is not a change. */
function normalize(signature: string): string {
  return signature
    .replace(/\s+/g, ' ')
    .replace(/,? ?([)\]}>])/g, '$1')
    .replace(/([([{<]) /g, '$1')
    .replace(/"/g, "'")
    .trim();
}

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  const sticky = new RegExp(pattern.source, pattern.flags.includes('y') ? pattern.flags : `${pattern.flags}y`);
  sticky.lastIndex = at;
  return sticky.exec(text);
}
