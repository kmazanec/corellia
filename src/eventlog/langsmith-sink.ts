/**
 * The LangSmith adapter: an {@link EventSink} that shows a tree as a LangSmith
 * trace, over the public REST API with no vendor SDK (ADR-001).
 *
 * Goals become nested `chain` runs. The steps where a brain answered (decide,
 * produce, judge, repair) become child `llm` runs carrying token counts and cost,
 * tool calls become child `tool` runs, and the engine's own bookkeeping becomes
 * events on the goal's run. What counts as a goal, a step, or an error is decided
 * once, in {@link TraceProjection}, and shared with the OTLP adapter.
 *
 * A goal's run is posted when the goal opens and patched when it closes, so a
 * tree is visible while it works. Batching, deadlines, and failure handling are
 * the shared {@link BatchExporter}'s: `emit` never blocks or throws, and the API
 * key never appears in a diagnostic.
 */

import type { EventSink, FactoryEvent } from '../contract/events.js';
import { BatchExporter, type ExportControls } from './batch-exporter.js';
import { closedGoalRun, openedGoalRun, stepRun, type LangSmithRun } from './langsmith-encoding.js';
import { TraceProjection } from './trace-projection.js';

/** The API of LangSmith's US cloud; other regions and self-hosted installs set their own. */
export const DEFAULT_LANGSMITH_ENDPOINT = 'https://api.smith.langchain.com';

export interface LangSmithSinkOptions extends ExportControls {
  apiKey: string;
  /** API base URL, as LangSmith documents it for the region or install. */
  endpoint?: string;
  /** The project runs are filed under. Without one, LangSmith uses `default`. */
  project?: string;
  /** Needed when the key belongs to several workspaces. */
  workspaceId?: string;
}

/** A run to create (`post`), or the final record of one already created (`patch`). */
interface RunWrite {
  op: 'post' | 'patch';
  run: LangSmithRun;
}

export class LangSmithSink implements EventSink {
  readonly #trace = new TraceProjection();
  readonly #exporter: BatchExporter<RunWrite>;
  readonly #project: string | undefined;

  constructor(opts: LangSmithSinkOptions) {
    this.#project = opts.project;
    this.#exporter = new BatchExporter<RunWrite>(
      {
        name: 'langsmith-sink',
        unit: 'run writes',
        url: `${(opts.endpoint ?? DEFAULT_LANGSMITH_ENDPOINT).replace(/\/+$/, '')}/runs/batch`,
        headers: {
          'x-api-key': opts.apiKey,
          ...(opts.workspaceId !== undefined ? { 'x-tenant-id': opts.workspaceId } : {}),
        },
        secrets: [opts.apiKey],
        body: batchBody,
      },
      opts,
    );
  }

  emit(event: FactoryEvent): void {
    const signal = this.#trace.fold(event);
    switch (signal?.kind) {
      case 'opened':
        this.#exporter.add({ op: 'post', run: openedGoalRun(signal.goal, this.#project) });
        break;
      case 'step':
        if (signal.step.kind === 'event') return; // Carried on the goal's run when it closes.
        this.#exporter.add({ op: 'post', run: stepRun(signal.goal, signal.step, this.#project) });
        break;
      case 'closed':
        this.#exporter.add({ op: 'patch', run: closedGoalRun(signal.goal, this.#project) });
        break;
      default:
        break;
    }
  }

  /** Drain everything buffered, closing still-open goals as incomplete. */
  async flush(): Promise<void> {
    for (const goal of this.#trace.closeOpen()) {
      this.#exporter.add({ op: 'patch', run: closedGoalRun(goal, this.#project) });
    }
    await this.#exporter.flush();
  }
}

/**
 * The batch request. A run opened and closed within one batch is created whole,
 * so the two halves of its record cannot be applied out of order.
 */
function batchBody(writes: RunWrite[]): { post: LangSmithRun[]; patch: LangSmithRun[] } {
  const post = new Map<string, LangSmithRun>();
  const patch = new Map<string, LangSmithRun>();
  for (const { op, run } of writes) {
    (op === 'post' || post.has(run.id) ? post : patch).set(run.id, run);
  }
  return { post: [...post.values()], patch: [...patch.values()] };
}
