/**
 * The export half every trace adapter shares: buffer items, POST them in batches,
 * and never let a backend's trouble reach the run.
 *
 * `add` only buffers. A request leaves when enough items wait, or when the flush
 * interval passes, and nothing awaits it. One request is on the wire at a time
 * and each carries everything waiting, so a backend that needs its records in
 * order gets them in order, and a slow one makes requests larger, not more
 * numerous. Every request has a deadline, so a hung backend cannot hold up a
 * shutdown.
 *
 * A failure drops its batch and is logged at most once until a request succeeds
 * again. There is no retry: the event log is the durable record. Credentials
 * named in `secrets` are removed from anything logged, since an HTTP client may
 * quote a header it rejects.
 */

/** The subset of `fetch` an exporter needs — injectable so tests never hit the network. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number }>;

/** A pausable timer seam so tests can drive the flush clock deterministically. */
export interface TimerControl {
  set(callback: () => void, ms: number): void;
  clear(): void;
}

/** The knobs an adapter passes through to its exporter. */
export interface ExportControls {
  /** Export once this many items are buffered. Default 50. */
  batchSize?: number;
  /** Export at most this often (ms) even below the batch size. Default 5000. */
  flushIntervalMs?: number;
  /** Abandon a request after this many ms. Default 5000. */
  timeoutMs?: number;
  /** Injected fetch; defaults to the global. */
  fetch?: FetchLike;
  /** Injected interval timer; defaults to setInterval/clearInterval. */
  timer?: TimerControl;
  /** Sink for one-line diagnostics; defaults to console.warn. */
  onError?: (message: string) => void;
}

export interface BatchDestination<T> {
  /** Prefixes every diagnostic, e.g. `otlp-sink`. */
  name: string;
  /** What the items are called in a diagnostic, e.g. `spans`. */
  unit: string;
  url: string;
  headers: Record<string, string>;
  /** Credential values that must never appear in a diagnostic. */
  secrets: readonly string[];
  /** Build the JSON request body for one batch. */
  body: (items: T[]) => unknown;
}

export class BatchExporter<T> {
  readonly #to: BatchDestination<T>;
  readonly #batchSize: number;
  readonly #flushIntervalMs: number;
  readonly #timeoutMs: number;
  readonly #fetch: FetchLike;
  readonly #timer: TimerControl;
  readonly #onError: (message: string) => void;

  #waiting: T[] = [];
  #sending: Promise<void> | undefined;
  #timerRunning = false;
  #errorLoggedThisBurst = false;

  constructor(destination: BatchDestination<T>, controls: ExportControls = {}) {
    this.#to = destination;
    this.#batchSize = controls.batchSize ?? 50;
    this.#flushIntervalMs = controls.flushIntervalMs ?? 5000;
    this.#timeoutMs = controls.timeoutMs ?? 5000;
    this.#fetch = controls.fetch ?? defaultFetch;
    this.#timer = controls.timer ?? defaultTimer();
    this.#onError = controls.onError ?? ((m) => console.warn(m));
  }

  /** Buffer one item, starting a request if enough are waiting. */
  add(item: T): void {
    this.#waiting.push(item);
    this.#startTimer();
    if (this.#waiting.length >= this.#batchSize) void this.#send();
  }

  /** Stop the timer and wait until everything added so far has been sent or dropped. */
  async flush(): Promise<void> {
    this.#timer.clear();
    this.#timerRunning = false;
    await this.#sending;
    await this.#send();
  }

  /** The request on the wire, or a new one carrying everything waiting. */
  #send(): Promise<void> {
    if (this.#sending !== undefined) return this.#sending;
    if (this.#waiting.length === 0) return Promise.resolve();
    const items = this.#waiting;
    this.#waiting = [];
    this.#sending = this.#post(items).finally(() => {
      this.#sending = undefined;
      if (this.#waiting.length >= this.#batchSize) void this.#send();
    });
    return this.#sending;
  }

  async #post(items: T[]): Promise<void> {
    try {
      const res = await this.#fetch(this.#to.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.#to.headers },
        body: JSON.stringify(this.#to.body(items)),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (res.ok) {
        this.#errorLoggedThisBurst = false;
      } else {
        this.#logOnce(`backend returned HTTP ${res.status} (dropped ${items.length} ${this.#to.unit})`);
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.#logOnce(`export failed (dropped ${items.length} ${this.#to.unit}): ${detail}`);
    }
  }

  #logOnce(message: string): void {
    if (this.#errorLoggedThisBurst) return;
    this.#errorLoggedThisBurst = true;
    this.#onError(`[${this.#to.name}] ${this.#withoutSecrets(message)}`);
  }

  #withoutSecrets(message: string): string {
    return this.#to.secrets
      .filter((secret) => secret.length > 0)
      .reduce((text, secret) => text.replaceAll(secret, '[redacted]'), message);
  }

  #startTimer(): void {
    if (this.#timerRunning) return;
    this.#timerRunning = true;
    this.#timer.set(() => void this.#send(), this.#flushIntervalMs);
  }
}

const defaultFetch: FetchLike = (url, init) =>
  fetch(url, init).then((res) => ({ ok: res.ok, status: res.status }));

function defaultTimer(): TimerControl {
  let handle: ReturnType<typeof setInterval> | undefined;
  return {
    set(callback, ms) {
      handle = setInterval(callback, ms);
      // Do not keep the process alive solely for the flush timer.
      if (typeof handle.unref === 'function') handle.unref();
    },
    clear() {
      if (handle !== undefined) clearInterval(handle);
      handle = undefined;
    },
  };
}
