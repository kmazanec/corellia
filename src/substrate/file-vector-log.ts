/**
 * File-backed {@link VectorLog} for a single machine: one append-only file per
 * vector space, in a directory that ignores itself so it never shows in the
 * target repo's status.
 *
 * Each record is a line, `<key> <base64 float32s>`, with a newline on both
 * sides. Several processes may append at once and any of them may die mid-write:
 * a torn record ends at the next newline and is read as damaged, which costs one
 * region being embedded again.
 *
 * The file is a cache. It only grows, and deleting it is always safe.
 */

import { createReadStream } from 'node:fs';
import { appendFile, mkdir, open, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { VectorLog } from '../contract/semantic-index.js';

const NEWLINE = 0x0a;
const KEY_LENGTH = 64;
const READS_AT_ONCE = 64;

/** Where one record's base64 lies in the file. */
interface RecordSpan {
  offset: number;
  length: number;
}

export class FileVectorLog implements VectorLog {
  readonly #dir: string;
  readonly #file: string;
  readonly #spans = new Map<string, RecordSpan>();
  /** The file is indexed up to here; appends, this process's or another's, lie beyond. */
  #indexedTo = 0;
  #indexing: Promise<void> = Promise.resolve();

  constructor(dir: string, space: string) {
    this.#dir = dir;
    this.#file = join(dir, `${space}.vectors`);
  }

  async load(keys: readonly string[]): Promise<Map<string, Float32Array>> {
    await (this.#indexing = this.#indexing.catch(() => undefined).then(() => this.#indexNewRecords()));
    const vectors = new Map<string, Float32Array>();
    const stored = keys.filter((key) => this.#spans.has(key));
    if (stored.length === 0) return vectors;

    const handle = await open(this.#file, 'r');
    try {
      for (let next = 0; next < stored.length; next += READS_AT_ONCE) {
        await Promise.all(
          stored.slice(next, next + READS_AT_ONCE).map(async (key) => {
            const { offset, length } = this.#spans.get(key)!;
            const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, offset);
            const vector = bytesRead === length ? decodeVector(buffer) : null;
            if (vector !== null) vectors.set(key, vector);
          }),
        );
      }
    } finally {
      await handle.close();
    }
    return vectors;
  }

  async append(vectors: ReadonlyMap<string, Float32Array>): Promise<void> {
    if (vectors.size === 0) return;
    await mkdir(this.#dir, { recursive: true });
    await writeFile(join(this.#dir, '.gitignore'), '*\n');
    const records = [...vectors].map(([key, vector]) => `\n${key} ${encodeVector(vector)}\n`);
    await appendFile(this.#file, records.join(''));
  }

  /** Record where every record written since the last look lies. A later record of a key wins. */
  async #indexNewRecords(): Promise<void> {
    const size = await stat(this.#file).then((info) => info.size, () => 0);
    if (size < this.#indexedTo) {
      // The cache was deleted or replaced underneath this process.
      this.#spans.clear();
      this.#indexedTo = 0;
    }
    if (size === this.#indexedTo) return;

    let carried = Buffer.alloc(0);
    for await (const read of createReadStream(this.#file, { start: this.#indexedTo, end: size - 1 })) {
      const block = Buffer.concat([carried, read as Buffer]);
      let lineStart = 0;
      for (let end = block.indexOf(NEWLINE); end !== -1; end = block.indexOf(NEWLINE, lineStart)) {
        this.#indexRecord(block, lineStart, end);
        lineStart = end + 1;
      }
      this.#indexedTo += lineStart;
      carried = block.subarray(lineStart);
    }
  }

  #indexRecord(block: Buffer, start: number, end: number): void {
    const length = end - start - KEY_LENGTH - 1;
    if (length <= 0) return;
    const key = block.toString('latin1', start, start + KEY_LENGTH);
    if (/^[0-9a-f]{64}$/.test(key)) {
      this.#spans.set(key, { offset: this.#indexedTo + start + KEY_LENGTH + 1, length });
    }
  }
}

function encodeVector(vector: Float32Array): string {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString('base64');
}

/** The vector in a record, or null for one torn by an interrupted write. */
function decodeVector(base64: Buffer): Float32Array | null {
  const bytes = Buffer.from(base64.toString('latin1'), 'base64');
  if (bytes.length === 0 || bytes.length % 4 !== 0) return null;
  return new Float32Array(Uint8Array.from(bytes).buffer);
}
