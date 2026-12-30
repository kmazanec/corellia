/**
 * A TOML reader for provider configs. Covers tables, arrays of tables, dotted
 * and quoted keys, strings, numbers, booleans, dates (kept as text), arrays, and
 * inline tables; anything else throws, so a file it accepts is a file it read.
 */

type Table = Record<string, unknown>;

const BARE_VALUE = /^(?:[+-]?(?:\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?|inf|nan)|0x[\da-fA-F_]+|0o[0-7_]+|0b[01_]+|true|false|\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2})$/;

export function parseToml(source: string): Table {
  return new TomlReader(source).document();
}

class TomlReader {
  readonly #text: string;
  #at = 0;

  constructor(source: string) {
    this.#text = source.replace(/\r\n/g, '\n');
  }

  document(): Table {
    const root: Table = {};
    const declared = new Set<string>();
    let table = root;
    for (this.#skipBlank(); this.#at < this.#text.length; this.#skipBlank()) {
      if (this.#peek() === '[') table = this.#header(root, declared);
      else this.#pair(table);
      this.#endOfLine();
    }
    return root;
  }

  #header(root: Table, declared: Set<string>): Table {
    const isArray = this.#text.startsWith('[[', this.#at);
    this.#at += isArray ? 2 : 1;
    const path = this.#keyPath();
    this.#expect(isArray ? ']]' : ']');
    const last = path[path.length - 1]!;
    const parent = this.#descend(root, path.slice(0, -1));
    if (isArray) {
      const list = (parent[last] ??= []);
      if (!Array.isArray(list)) this.#fail(`"${path.join('.')}" is not an array of tables`);
      const entry: Table = {};
      (list as unknown[]).push(entry);
      // Tables under an array entry may repeat once per entry.
      for (const name of declared) if (name.startsWith(`${path.join('.')}.`)) declared.delete(name);
      return entry;
    }
    const name = path.join('.');
    if (declared.has(name)) this.#fail(`table [${name}] is declared twice`);
    declared.add(name);
    return this.#descend(parent, [last]);
  }

  #pair(table: Table): void {
    const path = this.#keyPath();
    this.#expect('=');
    this.#skipSpaces();
    const value = this.#value();
    const parent = this.#descend(table, path.slice(0, -1));
    const last = path[path.length - 1]!;
    if (last in parent) this.#fail(`key "${path.join('.')}" is set twice`);
    parent[last] = value;
  }

  #descend(from: Table, path: string[]): Table {
    let table = from;
    for (const key of path) {
      const next = (table[key] ??= {});
      const target: unknown = Array.isArray(next) ? next[next.length - 1] : next;
      if (target === null || typeof target !== 'object') this.#fail(`"${key}" is a value, not a table`);
      table = target as Table;
    }
    return table;
  }

  #keyPath(): string[] {
    const path: string[] = [];
    do {
      this.#skipSpaces();
      const quote = this.#peek();
      if (quote === '"' || quote === "'") path.push(this.#string());
      else path.push(this.#match(/[A-Za-z0-9_-]+/y) ?? this.#fail('expected a key'));
      this.#skipSpaces();
    } while (this.#take('.'));
    return path;
  }

  #value(): unknown {
    const next = this.#peek();
    if (next === '"' || next === "'") return this.#string();
    if (next === '[') return this.#array();
    if (next === '{') return this.#inlineTable();
    const bare = (this.#match(/[^,\]}#\n]+/y) ?? '').trim();
    if (!BARE_VALUE.test(bare)) this.#fail('expected a value');
    if (bare === 'true' || bare === 'false') return bare === 'true';
    const number = Number(bare.replace(/_/g, ''));
    return Number.isNaN(number) ? bare : number;
  }

  #string(): string {
    const quote = this.#peek()!;
    const fence = quote.repeat(3);
    if (this.#take(fence)) {
      const end = this.#text.indexOf(fence, this.#at);
      if (end === -1) this.#fail('unterminated multi-line string');
      const body = this.#text.slice(this.#at, end);
      this.#at = end + 3;
      return body.replace(/^\n/, '');
    }
    if (quote === "'") {
      const body = this.#match(/'[^'\n]*'/y) ?? this.#fail('unterminated string');
      return body.slice(1, -1);
    }
    const body = this.#match(/"(?:[^"\\\n]|\\.)*"/y) ?? this.#fail('unterminated string');
    try {
      return JSON.parse(body) as string;
    } catch {
      return this.#fail('unknown escape in string');
    }
  }

  #array(): unknown[] {
    this.#expect('[');
    const items: unknown[] = [];
    for (this.#skipBlank(); !this.#take(']'); this.#skipBlank()) {
      items.push(this.#value());
      this.#skipBlank();
      if (!this.#take(',') && this.#peek() !== ']') this.#fail('expected "," or "]" in array');
    }
    return items;
  }

  #inlineTable(): Table {
    this.#expect('{');
    const table: Table = {};
    this.#skipSpaces();
    if (this.#take('}')) return table;
    do {
      this.#pair(table);
      this.#skipSpaces();
    } while (this.#take(','));
    this.#expect('}');
    return table;
  }

  #endOfLine(): void {
    this.#skipSpaces();
    this.#match(/#[^\n]*/y);
    if (this.#at < this.#text.length && !this.#take('\n')) this.#fail('unexpected text after the value');
  }

  #skipSpaces(): void {
    this.#match(/[ \t]+/y);
  }

  #skipBlank(): void {
    this.#match(/(?:[ \t\n]|#[^\n]*)+/y);
  }

  #peek(): string | undefined {
    return this.#text[this.#at];
  }

  #take(literal: string): boolean {
    if (!this.#text.startsWith(literal, this.#at)) return false;
    this.#at += literal.length;
    return true;
  }

  #expect(literal: string): void {
    this.#skipSpaces();
    if (!this.#take(literal)) this.#fail(`expected "${literal}"`);
  }

  #match(pattern: RegExp): string | null {
    pattern.lastIndex = this.#at;
    const found = pattern.exec(this.#text)?.[0];
    if (found === undefined) return null;
    this.#at += found.length;
    return found;
  }

  #fail(problem: string): never {
    throw new Error(`line ${this.#text.slice(0, this.#at).split('\n').length}: ${problem}`);
  }
}
