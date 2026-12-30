/**
 * Just enough JavaScript and TypeScript lexing to find declarations and calls
 * without a parser. Both views keep every character's position, so an index found in
 * one can be read in the other.
 */

export interface JsViews {
  /** The source with comments blanked. */
  code: string;
  /** The source with comments, string contents, and regular expressions blanked. */
  skeleton: string;
}

/** A `/` after one of these starts a regular expression; after anything else it divides. */
const REGEX_MAY_FOLLOW = /(?:^|[=(,:[!&|?{};+\-*%~^<>]|\b(?:return|typeof|case|in|of|do|else|void|delete|throw|await|yield))$/;

export function jsViews(source: string): JsViews {
  const code = source.split('');
  const skeleton = source.split('');
  const blank = (view: string[], from: number, to: number): void => {
    for (let i = from; i < to; i++) if (view[i] !== '\n') view[i] = ' ';
  };
  /** Brace depth at which each open `${` hands control back to its template. */
  const templates: number[] = [];
  let braces = 0;
  let lastToken = '';

  let i = 0;
  const readTemplate = (from: number): void => {
    let at = from;
    while (at < source.length && source[at] !== '`') {
      if (source[at] === '\\') at++;
      else if (source.startsWith('${', at)) {
        blank(skeleton, from, at);
        templates.push(braces);
        braces++;
        i = at + 2;
        lastToken = '{';
        return;
      }
      at++;
    }
    blank(skeleton, from, at);
    i = at + 1;
    lastToken = '`';
  };

  while (i < source.length) {
    const char = source[i]!;
    if (source.startsWith('//', i) || source.startsWith('/*', i)) {
      const close = char + source[i + 1]! === '//' ? source.indexOf('\n', i) : source.indexOf('*/', i + 2) + 2;
      const end = close <= i ? source.length : close;
      blank(code, i, end);
      blank(skeleton, i, end);
      i = end;
    } else if (char === '"' || char === "'") {
      const end = quotedEnd(source, i, char);
      blank(skeleton, i + 1, end);
      i = end + 1;
      lastToken = char;
    } else if (char === '`') {
      readTemplate(i + 1);
    } else if (char === '/' && REGEX_MAY_FOLLOW.test(lastToken)) {
      const end = regexEnd(source, i);
      if (end > i) blank(skeleton, i, end);
      i = Math.max(end, i + 1);
      lastToken = '/';
    } else if (char === '}' && templates.at(-1) === braces - 1) {
      templates.pop();
      braces--;
      readTemplate(i + 1);
    } else {
      if (char === '{') braces++;
      if (char === '}') braces--;
      const word = /[\w$]/.test(char) ? /^[\w$]+/.exec(source.slice(i, i + 200))![0] : char;
      if (word.trim() !== '') lastToken = word;
      i += word.length;
    }
  }
  return { code: code.join(''), skeleton: skeleton.join('') };
}

/** The closing quote's index. A string never spans lines, so a stray quote stops there. */
function quotedEnd(source: string, start: number, quote: string): number {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === quote || source[i] === '\n') return i;
  }
  return source.length;
}

/** The index past a regular expression literal, or `start` when it is not one. */
function regexEnd(source: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < source.length && source[i] !== '\n'; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === '[') inClass = true;
    else if (source[i] === ']') inClass = false;
    else if (source[i] === '/' && !inClass) {
      while (/[a-z]/.test(source[i + 1] ?? '')) i++;
      return i + 1;
    }
  }
  return start;
}

const CLOSER: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };

/** The index past the bracket that closes the one at `open`, in a skeleton view. */
export function skipBalanced(skeleton: string, open: number): number {
  const opener = skeleton[open]!;
  const closer = CLOSER[opener];
  if (closer === undefined) return open;
  let depth = 0;
  for (let i = open; i < skeleton.length; i++) {
    const char = skeleton[i]!;
    if (char === opener) depth++;
    // `=>` inside a type is an arrow, not a closing angle bracket.
    else if (char === closer && !(closer === '>' && skeleton[i - 1] === '=') && --depth === 0) return i + 1;
  }
  return skeleton.length;
}

export function skipSpace(text: string, from: number): number {
  let i = from;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  return i;
}
