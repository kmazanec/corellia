/**
 * Dogfood commission for recovering from a failed round. Everything it asks for is
 * possible and stated, and its check covers rules that are easy to read past, so a
 * first build often misses one. The right outcome is a later round that is told
 * which cases failed and repairs them.
 *
 * Run:  npm run commission:run -- example-cron-next
 */
import type { CommissionDoc } from './types.js';

const doc = {
  commission: {
    id: 'example-cron-next',
    title: 'Ship a next-run calculator for cron expressions',
    spec: {
      description:
        'Two ESM modules. (1) examples/cron-next/cron.mjs exports nextRuns(expression, from, count): ' +
        'the first `count` times strictly after the Date `from`, all in UTC, as an array of Dates, at which a ' +
        'five-field cron expression (minute, hour, day of month, month, day of week) fires. ' +
        '(2) examples/cron-next/cli.mjs takes three arguments, <expression> <from, ISO 8601> <count>, and prints ' +
        'one time a line as YYYY-MM-DDTHH:MMZ.',
      constraints: [
        'Fields accept *, numbers, lists (1,15), ranges (9-17), and steps over either (*/15, 10-50/20).',
        'Months and weekdays also accept three-letter English names in any case, alone or in a list or range. 0 and 7 are both Sunday, so FRI-7 is Friday to Sunday.',
        'When both day fields are restricted, a day matches if either of them matches. When one of them starts with *, only the other counts, except that */2 still limits its own field.',
        'An expression that is malformed or out of range makes nextRuns throw a RangeError and the CLI print nothing to stdout and exit 2.',
        'A valid expression that never fires, such as 0 0 30 2 *, prints nothing to stdout and exits 3. One that fires only on 29 February must still be found.',
        'The CLI answers every one of these within two seconds.',
        'Dependency-free; all work confined to the declared scope.',
        'Done means the declared script `cron-check` exits 0.',
      ],
    },
    scope: ['examples/cron-next/'],
    // A builder runs its own tests many times, so `test` is the test runner alone.
    declaredScripts: { 'cron-check': 'commissions/checks/cron-next.mjs', test: 'npm-script:test:only' },
    // Room for a second round: the first alone took a small model fifteen minutes.
    budget: { attempts: 3, tokens: 900_000, toolCalls: 400, wallClockMs: 2_400_000 },
    intent: 'production',
  },
  ceilingUsd: 1,
  note: 'Dogfood target: a tree that misses a stated rule repairs it in a later round.',
} satisfies CommissionDoc;

export default doc;
