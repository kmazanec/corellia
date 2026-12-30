/**
 * The commission `live:knowledge` compares the coverage gate on: a small feature
 * inside a directory that exists and that a builder has to understand first.
 *
 * Run:  npm run live:knowledge -- logs-since
 *       npm run commission:run -- logs-since
 */
import type { CommissionDoc } from './types.js';

const doc = {
  commission: {
    id: 'logs-since',
    title: 'Limit corellia logs to recent events',
    spec: {
      description:
        'An operator reading the event log with `corellia logs` can ask for only what happened recently: ' +
        '`--since <duration>` leaves out every event older than that, counted back from now. A duration is a ' +
        'whole number and a unit: s, m, h, or d (for example 90s, 10m, 2h, 7d). It works when reading a ' +
        'finished log and when following a live one, and together with the filters the command already has. ' +
        'Anything that is not such a duration is refused: a message naming the bad value, a non-zero exit ' +
        'code, and no log output. Without the option the command prints what it does today.',
      constraints: [
        'Done means the declared script `logs-since` exits 0, and typecheck and the existing tests stay green.',
        'The new behavior has focused tests beside the existing ones for this command.',
        'No new dependencies.',
      ],
    },
    scope: ['src/eventlog/', 'tests/eventlog/'],
    declaredScripts: { 'logs-since': 'commissions/checks/logs-since.mjs' },
    budget: {
      attempts: 3,
      tokens: 1_000_000,
      toolCalls: 300,
      wallClockMs: 2_700_000, // 45 minutes
    },
    intent: 'production',
  },
  ceilingUsd: 5,
  note: 'Scoped to a directory that exists, so the coverage gate has a region to read before the build.',
} satisfies CommissionDoc;

export default doc;
