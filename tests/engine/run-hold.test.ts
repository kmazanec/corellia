import { expect, it, vi } from 'vitest';

import type { Goal } from '../../src/contract/goal.js';
import type { ScriptResult } from '../../src/contract/tool.js';
import { endingBroker, heldBroker, heldChecks, type RunHold } from '../../src/engine/run-hold.js';

const passed: ScriptResult = { ok: true, exitStatus: 0, output: '', fullOutput: '', durationMs: 1, timedOut: false };

it('starts no tool, script or capture once the run may not go on', async () => {
  let refusal: string | null = null;
  const hold: RunHold = { refusal: async () => refusal, signal: new AbortController().signal };
  const execute = vi.fn(async () => ({ callId: 'c', ok: true, output: '' }));
  const [runScript, runScriptAtBase] = [vi.fn(async () => passed), vi.fn(async () => passed)];
  const runCapture = vi.fn(async () => ({ ok: true }) as never);
  const broker = heldBroker({ execute }, hold);
  const checks = heldChecks({ sandboxRoot: '/w', runScript, runScriptAtBase, runCapture }, hold);
  const acts = [
    () => broker.execute({ id: 'g' } as Goal, { id: 'c', name: 'read_file', args: {} }),
    () => checks.runScript!('test'),
    () => checks.runScriptAtBase!('test'),
    () => checks.runCapture!('home'),
  ];
  for (const act of acts) await act();
  refusal = 'this worker lost the job';
  for (const act of acts) await expect(act()).rejects.toThrow('this worker lost the job');
  for (const started of [execute, runScript, runScriptAtBase, runCapture]) expect(started).toHaveBeenCalledTimes(1);
  expect(checks.sandboxRoot).toBe('/w');
});

it('still tells a model what each tool takes', () => {
  const def = { name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' } } } };
  const broker = { execute: vi.fn(), defs: () => [def] };
  const hold: RunHold = { refusal: async () => null, signal: new AbortController().signal };
  expect(endingBroker(heldBroker(broker, hold), () => null).defs!()).toEqual([def]);
  expect(heldBroker({ execute: vi.fn() }, hold).defs).toBeUndefined();
});
