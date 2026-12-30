/**
 * The end of a CI job's log, where it says why it failed. A log can be larger than
 * memory, so it is read as it arrives and only its last part is kept.
 */

/** Kept while reading. Enough to hold the failing step when others report after it. */
const KEPT_BYTES = 256 * 1024;
/** Past this the end is not waited for. */
const MOST_BYTES = 64 * 1024 * 1024;

const TIMESTAMP = /^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm;
const COLOUR = /\u001b\[[0-9;]*[A-Za-z]/g;
/** How GitHub Actions marks the line a step failed with. */
const FAILED_LINE = '##[error]';

/** The log up to where it failed, without what only a terminal needs. Null when it is too long to read to its end. */
export async function readLogTail(response: Response): Promise<string | null> {
  const read = response.body === null ? { bytes: new Uint8Array(), cut: false } : await lastBytes(response.body);
  if (read === null) return null;
  const text = new TextDecoder().decode(read.bytes);
  // The first line kept is likely the end of one.
  const whole = read.cut ? text.slice(text.indexOf('\n') + 1) : text;
  return upToFailure(whole.replace(/\r\n?/g, '\n').replace(TIMESTAMP, '').replace(COLOUR, '')).trimEnd();
}

/** Steps that clean up run after the one that failed, and say nothing about it. */
function upToFailure(log: string): string {
  const failed = log.lastIndexOf(FAILED_LINE);
  const end = failed === -1 ? -1 : log.indexOf('\n', failed);
  return end === -1 ? log : log.slice(0, end);
}

async function lastBytes(body: ReadableStream<Uint8Array>): Promise<{ bytes: Uint8Array; cut: boolean } | null> {
  const kept: Uint8Array[] = [];
  let size = 0;
  let read = 0;
  const reader = body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    kept.push(next.value);
    size += next.value.length;
    read += next.value.length;
    if (read > MOST_BYTES) {
      await reader.cancel();
      return null;
    }
    while (size - kept[0]!.length >= KEPT_BYTES) size -= kept.shift()!.length;
  }
  const bytes = Buffer.concat(kept);
  return { bytes: bytes.subarray(-KEPT_BYTES), cut: read > KEPT_BYTES };
}
