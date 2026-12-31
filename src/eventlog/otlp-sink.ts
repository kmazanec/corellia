/**
 * The OTLP trace adapter: an {@link EventSink} exporting the factory's goal tree
 * to any OTLP/HTTP JSON collector (Grafana Tempo, Honeycomb, Datadog, …) with NO
 * vendor SDK — plain `fetch` against the OTLP/HTTP JSON encoding (ADR-001,
 * dependency-free core).
 *
 * Each goal becomes one span: its steps are span events, its usage is attributes,
 * and a blocking outcome or a failed verdict is an error status. What counts as a
 * goal, a step, or an error is decided once, in {@link TraceProjection}, and
 * shared with the LangSmith adapter (docs/observability.md).
 *
 * A span is exportable only once its goal has closed. `flush()` drains everything,
 * marking still-open spans `factory.incomplete=true` rather than dropping them.
 * Batching, deadlines, and failure handling are the shared {@link BatchExporter}'s;
 * the OTLP wire format lives in {@link ./otlp-encoding.js}.
 */

import type { EventSink, FactoryEvent } from '../contract/events.js';
import { BatchExporter, type ExportControls } from './batch-exporter.js';
import { goalSpan, traceRequest, type OtlpSpan } from './otlp-encoding.js';
import { TraceProjection } from './trace-projection.js';

export interface OtlpSinkOptions extends ExportControls {
  /** Collector base URL; `/v1/traces` is appended if not already present. */
  endpoint: string;
  /** Extra headers (auth) — e.g. Honeycomb's `x-honeycomb-team`, Grafana's `Authorization`. */
  headers?: Record<string, string>;
  /** `service.name` resource attribute. Defaults to `corellia`. */
  serviceName?: string;
}

export class OtlpSink implements EventSink {
  readonly #trace = new TraceProjection();
  readonly #exporter: BatchExporter<OtlpSpan>;

  constructor(opts: OtlpSinkOptions) {
    const headers = opts.headers ?? {};
    this.#exporter = new BatchExporter<OtlpSpan>(
      {
        name: 'otlp-sink',
        unit: 'spans',
        url: tracesEndpoint(opts.endpoint),
        headers,
        secrets: Object.values(headers),
        body: (spans) => traceRequest(opts.serviceName ?? 'corellia', spans),
      },
      opts,
    );
  }

  emit(event: FactoryEvent): void {
    const signal = this.#trace.fold(event);
    if (signal?.kind === 'closed') this.#exporter.add(goalSpan(signal.goal));
  }

  /** Drain every buffered span — closed and still-open (marked incomplete) — and stop the timer. */
  async flush(): Promise<void> {
    for (const goal of this.#trace.closeOpen()) this.#exporter.add(goalSpan(goal));
    await this.#exporter.flush();
  }
}

function tracesEndpoint(endpoint: string): string {
  const trimmed = endpoint.replace(/\/+$/, '');
  return trimmed.endsWith('/v1/traces') ? trimmed : `${trimmed}/v1/traces`;
}
