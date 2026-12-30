/**
 * A YAML reader for provider configs. Covers block mappings and sequences,
 * quoted and plain scalars, block text (`|`, `>`), single-line flow collections,
 * and multiple documents. Anchors, aliases, tags, and merge keys throw: a file
 * it accepts is a file it read. Scalars stay text, since no check needs their type.
 */

interface Line {
  indent: number;
  text: string;
  number: number;
}

const PLAIN_START = /^[^\s\-?:,[\]{}#&*!|>'"%@`]|^[-?:](?=\S)/;

/** Every document in the file, in order. */
export function parseYaml(source: string): unknown[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const documents: unknown[] = [];
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && !/^---(?:\s|$)/.test(lines[i]!)) continue;
    const reader = new YamlReader(lines.slice(start, i), start);
    if (!reader.isEmpty) documents.push(reader.document());
    start = i + 1;
  }
  return documents;
}

class YamlReader {
  readonly #raw: string[];
  readonly #offset: number;
  #at = 0;

  constructor(raw: string[], offset: number) {
    this.#raw = raw;
    this.#offset = offset;
  }

  get isEmpty(): boolean {
    return this.#peek() === null;
  }

  document(): unknown {
    const value = this.#block(0);
    const extra = this.#peek();
    if (extra !== null) this.#fail('unexpected indentation', extra.number);
    return value;
  }

  /** The next line with content, without consuming it. */
  #peek(): Line | null {
    for (; this.#at < this.#raw.length; this.#at++) {
      const raw = this.#raw[this.#at]!;
      const indent = /^ */.exec(raw)![0].length;
      const number = this.#offset + this.#at + 1;
      if (raw[indent] === '\t') this.#fail('tabs cannot indent YAML', number);
      const text = withoutComment(raw.slice(indent));
      if (text !== '') return { indent, text, number };
    }
    return null;
  }

  #block(minIndent: number): unknown {
    const first = this.#peek();
    if (first === null || first.indent < minIndent) return null;
    if (/^-(?:\s|$)/.test(first.text)) return this.#sequence(first.indent);
    if (splitKey(first.text) !== null) return this.#mapping(first.indent);
    this.#at++;
    return this.#inline(first.text, first.number, first.indent);
  }

  #sequence(indent: number): unknown[] {
    const items: unknown[] = [];
    for (let line = this.#peek(); line !== null && line.indent === indent; line = this.#peek()) {
      const marker = /^-(?:\s+|$)/.exec(line.text);
      if (marker === null) break;
      const rest = line.text.slice(marker[0].length);
      if (rest === '') {
        this.#at++;
        items.push(this.#block(indent + 1));
      } else if (/^-\s/.test(rest) || splitKey(rest) !== null) {
        // The item's own block starts on the marker line: read it as if the marker were indentation.
        this.#raw[this.#at] = ' '.repeat(indent + marker[0].length) + rest;
        items.push(this.#block(indent + 1));
      } else {
        this.#at++;
        items.push(this.#inline(rest, line.number, indent));
      }
    }
    return items;
  }

  #mapping(indent: number): Record<string, unknown> {
    const map: Record<string, unknown> = {};
    for (let line = this.#peek(); line !== null && line.indent === indent; line = this.#peek()) {
      const pair = splitKey(line.text);
      if (pair === null) this.#fail('expected "key: value"', line.number);
      if (pair.key === '<<') this.#fail('merge keys are not supported', line.number);
      if (pair.key in map) this.#fail(`key "${pair.key}" is set twice`, line.number);
      this.#at++;
      map[pair.key] = pair.rest === '' ? this.#nested(indent) : this.#inline(pair.rest, line.number, indent);
    }
    return map;
  }

  /** The value under a bare `key:`. A sequence may sit at the key's own indentation. */
  #nested(indent: number): unknown {
    const next = this.#peek();
    if (next !== null && next.indent === indent && /^-(?:\s|$)/.test(next.text)) return this.#sequence(indent);
    return this.#block(indent + 1);
  }

  #inline(text: string, number: number, indent: number): unknown {
    if (/^[|>][+-]?\d?[+-]?$/.test(text)) return this.#blockText(indent);
    const flow = new FlowReader(text, (problem) => this.#fail(problem, number));
    const value = flow.whole();
    const next = this.#peek();
    if (next !== null && next.indent > indent) this.#fail('unexpected indentation', next.number);
    return value;
  }

  #blockText(indent: number): string {
    const body: string[] = [];
    for (; this.#at < this.#raw.length; this.#at++) {
      const raw = this.#raw[this.#at]!;
      if (raw.trim() !== '' && /^ */.exec(raw)![0].length <= indent) break;
      body.push(raw.trim());
    }
    return body.join('\n');
  }

  #fail(problem: string, number: number): never {
    throw new Error(`line ${number}: ${problem}`);
  }
}

/** Reads a scalar or a flow collection written on one line. */
class FlowReader {
  readonly #text: string;
  readonly #fail: (problem: string) => never;
  #at = 0;

  constructor(text: string, fail: (problem: string) => never) {
    this.#text = text;
    this.#fail = fail;
  }

  whole(): unknown {
    const inCollection = /^[[{]/.test(this.#text);
    const value = this.#value(inCollection);
    if (this.#at < this.#text.length) this.#fail('unexpected text after the value');
    return value;
  }

  #value(inCollection: boolean): unknown {
    const next = this.#text[this.#at];
    if (next === '[') return this.#collection(']', () => this.#value(true));
    if (next === '{') return Object.fromEntries(this.#collection('}', () => this.#pair()));
    if (next === '"' || next === "'") return this.#quoted();
    const rest = this.#text.slice(this.#at);
    if (!PLAIN_START.test(rest)) this.#fail('anchors, tags, and multi-line flow values are not supported');
    const plain = (inCollection ? /^(?:[^,[\]{}:]|:(?=[^\s,[\]{}]))+/ : /^.+/).exec(rest)?.[0] ?? '';
    if (/:\s/.test(plain)) this.#fail('a plain value cannot contain ": "; quote it');
    this.#at += plain.length;
    return plain.trim();
  }

  #collection<T>(close: string, item: () => T): T[] {
    this.#at++;
    const items: T[] = [];
    for (this.#spaces(); this.#text[this.#at] !== close; this.#spaces()) {
      if (this.#at >= this.#text.length) this.#fail(`expected "${close}" on the same line`);
      items.push(item());
      this.#spaces();
      if (this.#text[this.#at] === ',') this.#at++;
      else if (this.#text[this.#at] !== close) this.#fail(`expected "," or "${close}"`);
    }
    this.#at++;
    this.#spaces();
    return items;
  }

  #pair(): [string, unknown] {
    const key = this.#value(true);
    this.#spaces();
    if (typeof key !== 'string' || this.#text[this.#at] !== ':') this.#fail('expected "key: value" in { }');
    this.#at++;
    this.#spaces();
    return [key as string, /[,}]/.test(this.#text[this.#at] ?? '') ? null : this.#value(true)];
  }

  #quoted(): string {
    const pattern = this.#text[this.#at] === '"' ? /"((?:[^"\\]|\\.)*)"/y : /'((?:[^']|'')*)'/y;
    pattern.lastIndex = this.#at;
    const match = pattern.exec(this.#text);
    if (match === null) this.#fail('unterminated string');
    this.#at += match![0].length;
    this.#spaces();
    return match![1]!;
  }

  #spaces(): void {
    while (this.#text[this.#at] === ' ') this.#at++;
  }
}

/** Split `key: rest`, or null when the line is not a mapping entry. */
function splitKey(text: string): { key: string; rest: string } | null {
  const match =
    /^"((?:[^"\\]|\\.)*)"\s*:(?:\s+(.*))?$/.exec(text) ??
    /^'((?:[^']|'')*)'\s*:(?:\s+(.*))?$/.exec(text) ??
    /^((?![-?]\s)[^\s"'[\]{}#&*!|>%@`](?:[^:]|:(?=\S))*):(?:\s+(.*))?$/.exec(text);
  return match === null ? null : { key: match[1]!.trimEnd(), rest: match[2] ?? '' };
}

/** Drop a trailing ` # comment` that is outside quotes. */
function withoutComment(text: string): string {
  const code = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|(?<!\s)#|[^#"']|["'])*/.exec(
    text.startsWith('#') ? '' : text,
  )![0];
  return code.trimEnd();
}
