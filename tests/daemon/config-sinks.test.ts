/**
 * buildSinks() env-gating: the OTLP trace sink registers only when
 * CORELLIA_OTLP_ENDPOINT is set, the LangSmith sink only when LANGSMITH_API_KEY
 * is, and the notification sink only when CORELLIA_NOTIFY_WEBHOOK is; header env
 * vars are parsed leniently (a malformed value disables auth, not the whole
 * sink). And buildStore() drains whatever was registered when it closes.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { buildSinks, buildStore } from '../../src/daemon/config.js';
import { scrubEnv } from '../../src/engine/scrub-env.js';
import { LangSmithSink } from '../../src/eventlog/langsmith-sink.js';
import { OtlpSink } from '../../src/eventlog/otlp-sink.js';
import { StdoutSink } from '../../src/eventlog/stdout-sink.js';
import { NotificationSink } from '../../src/eventlog/notification-sink.js';

const SINK_KEYS = [
  'CORELLIA_OTLP_ENDPOINT',
  'CORELLIA_OTLP_HEADERS',
  'CORELLIA_SINK_STDOUT',
  'CORELLIA_NOTIFY_WEBHOOK',
  'CORELLIA_NOTIFY_HEADERS',
  'LANGSMITH_API_KEY',
  'LANGSMITH_ENDPOINT',
  'LANGSMITH_PROJECT',
  'LANGSMITH_WORKSPACE_ID',
  'DATABASE_URL',
  'CORELLIA_EVENTS_PATH',
] as const;
const SAVED = Object.fromEntries(SINK_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of SINK_KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
});

function clear(): void {
  for (const k of SINK_KEYS) delete process.env[k];
}

describe('buildSinks — OTLP registration', () => {
  it('registers no OTLP sink when CORELLIA_OTLP_ENDPOINT is unset', () => {
    clear();
    expect(buildSinks().some((s) => s instanceof OtlpSink)).toBe(false);
  });

  it('registers the OTLP sink when CORELLIA_OTLP_ENDPOINT is set', () => {
    clear();
    process.env['CORELLIA_OTLP_ENDPOINT'] = 'https://collector.example.com';
    const sinks = buildSinks();
    expect(sinks.some((s) => s instanceof OtlpSink)).toBe(true);
  });

  it('registers both stdout and OTLP sinks when both are enabled', () => {
    clear();
    process.env['CORELLIA_SINK_STDOUT'] = '1';
    process.env['CORELLIA_OTLP_ENDPOINT'] = 'https://collector.example.com';
    const sinks = buildSinks();
    expect(sinks.some((s) => s instanceof StdoutSink)).toBe(true);
    expect(sinks.some((s) => s instanceof OtlpSink)).toBe(true);
  });

  it('tolerates malformed CORELLIA_OTLP_HEADERS — the OTLP sink still registers', () => {
    clear();
    process.env['CORELLIA_OTLP_ENDPOINT'] = 'https://collector.example.com';
    process.env['CORELLIA_OTLP_HEADERS'] = 'not-json';
    expect(buildSinks().some((s) => s instanceof OtlpSink)).toBe(true);
  });

  it('accepts a JSON-object CORELLIA_OTLP_HEADERS', () => {
    clear();
    process.env['CORELLIA_OTLP_ENDPOINT'] = 'https://api.honeycomb.io';
    process.env['CORELLIA_OTLP_HEADERS'] = JSON.stringify({ 'x-honeycomb-team': 'KEY' });
    expect(buildSinks().some((s) => s instanceof OtlpSink)).toBe(true);
  });
});

describe('buildSinks — LangSmith registration', () => {
  it.each([undefined, '', '  '])('registers no LangSmith sink when LANGSMITH_API_KEY is %j', (value) => {
    clear();
    if (value !== undefined) process.env['LANGSMITH_API_KEY'] = value;
    expect(buildSinks()).toEqual([]);
  });

  it('registers the LangSmith sink on the key alone', () => {
    clear();
    process.env['LANGSMITH_API_KEY'] = 'lsv2_pt_x';
    expect(buildSinks().map((s) => s instanceof LangSmithSink)).toEqual([true]);
  });

  it('keeps the key out of child processes', () => {
    expect(scrubEnv({ LANGSMITH_API_KEY: 'lsv2_pt_x', PATH: '/bin' })).toEqual({ PATH: '/bin' });
  });
});

describe('buildStore — closing drains the sinks', () => {
  it('sends the last batch of a run to the configured LangSmith project before closing', async () => {
    clear();
    const tmp = mkdtempSync(join(tmpdir(), 'corellia-sinks-'));
    process.env['CORELLIA_EVENTS_PATH'] = join(tmp, 'events.jsonl');
    process.env['LANGSMITH_API_KEY'] = ' lsv2_pt_x\n';
    process.env['LANGSMITH_ENDPOINT'] = 'https://eu.api.smith.langchain.com';
    process.env['LANGSMITH_PROJECT'] = 'factory';
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 202 }));
    try {
      const { store, close } = buildStore();
      await store.append({
        type: 'goal-received', at: 1, goalId: 'g',
        goal: {
          id: 'g', type: 'implement', parentId: null, title: 'a goal', spec: {}, intent: 'production', scope: [],
          budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [],
        },
      });
      expect(fetched).not.toHaveBeenCalled(); // Batched: one event does not make a request.
      await close();

      expect(fetched).toHaveBeenCalledTimes(1);
      const [url, init] = fetched.mock.calls[0]!;
      expect(url).toBe('https://eu.api.smith.langchain.com/runs/batch');
      expect(init!.headers).toMatchObject({ 'x-api-key': 'lsv2_pt_x' });
      expect(JSON.parse(init!.body as string).post[0]).toMatchObject({ name: 'a goal', session_name: 'factory' });
    } finally {
      fetched.mockRestore();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('buildSinks — notification registration', () => {
  it('registers no notification sink when CORELLIA_NOTIFY_WEBHOOK is unset', () => {
    clear();
    expect(buildSinks().some((s) => s instanceof NotificationSink)).toBe(false);
  });

  it('registers the notification sink when CORELLIA_NOTIFY_WEBHOOK is set', () => {
    clear();
    process.env['CORELLIA_NOTIFY_WEBHOOK'] = 'https://hooks.example.com/notify';
    expect(buildSinks().some((s) => s instanceof NotificationSink)).toBe(true);
  });

  it('tolerates malformed CORELLIA_NOTIFY_HEADERS — the notification sink still registers', () => {
    clear();
    process.env['CORELLIA_NOTIFY_WEBHOOK'] = 'https://hooks.example.com/notify';
    process.env['CORELLIA_NOTIFY_HEADERS'] = 'not-json';
    expect(buildSinks().some((s) => s instanceof NotificationSink)).toBe(true);
  });

  it('registers all three sinks when every env var is enabled', () => {
    clear();
    process.env['CORELLIA_SINK_STDOUT'] = '1';
    process.env['CORELLIA_OTLP_ENDPOINT'] = 'https://collector.example.com';
    process.env['CORELLIA_NOTIFY_WEBHOOK'] = 'https://hooks.example.com/notify';
    const sinks = buildSinks();
    expect(sinks.some((s) => s instanceof StdoutSink)).toBe(true);
    expect(sinks.some((s) => s instanceof OtlpSink)).toBe(true);
    expect(sinks.some((s) => s instanceof NotificationSink)).toBe(true);
  });
});
