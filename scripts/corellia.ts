/**
 * corellia — the factory's CLI front door.
 *
 * A tiny subcommand dispatcher. Each subcommand owns its own behavior in a src/
 * module (dependency-free arg parsing, no yargs); this file only routes argv to
 * one and wires process concerns (exit code, SIGINT for the live tail).
 *
 * USAGE
 *   npx tsx scripts/corellia.ts <command> [args]
 *   npm run logs -- [path] [--follow] [--tree] [--cost] [--goal <s>] [--type <e>]
 *
 * COMMANDS
 *   commission commission an issue from docs/issues/ through the front door or the job queue.
 *   logs       view the event log — replay a finished run, or --follow a live one.
 *   label      attach an exogenous outcome to every verdict in a tree.
 *   calibrate  replay a judge's golden set and print its agreement score.
 *   patterns   show which splits are ready to sign, then every split memo and its record.
 *   trust      promote a memo provisional → trusted (the authority gap; --by required).
 *   distrust   demote a memo trusted → provisional (deliberate; --by required).
 *   conform    replay a run's log and assert its runtime conduct invariants.
 *   memory     list what is remembered, and settle conflicts only a person can.
 *   consolidate  merge memories that say the same thing (--list runs no model).
 *   replay     re-run today's engine over a recorded run; report the first difference.
 */

import pg from 'pg';

import { parseLogsArgs, runLogs, type LogsConsole } from '../src/eventlog/logs-cli.js';
import { parseLabelArgs, runLabel } from '../src/eventlog/label-cli.js';
import { parseConformArgs, runConform } from '../src/eventlog/conform-cli.js';
import { parseReplayArgs, runReplay } from '../src/replay/replay-cli.js';
import { parseCalibrateArgs, runCalibrate } from '../src/eval/golden/calibrate-cli.js';
import { parseTrustArgs, runTrust, runPatternsList } from '../src/eventlog/patterns-cli.js';
import { buildStore, buildPatternStore, openEventLog, sharedStoreBeside } from '../src/daemon/config.js';
import { parseCommissionArgs, runCommission } from '../src/daemon/commission-cli.js';
import { buildLiveBrain, buildLiveRegistry, deriveRepoSlug } from '../src/daemon/live-engine.js';
import { parseConsolidateArgs, runConsolidate } from '../src/memory/consolidate-cli.js';
import { parseMemoryArgs, runMemory } from '../src/memory/memory-cli.js';
import { enqueueJob } from '../src/substrate/pg-enqueue.js';
import { loadDotEnv } from '../src/env.js';

const io: LogsConsole = {
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

const [command, ...rest] = process.argv.slice(2);

const COMMANDS = 'commission, logs, label, calibrate, patterns, trust, distrust, conform, memory, consolidate, replay';

/**
 * Open the event store and the pattern store on the daemon's substrate (Pg when
 * DATABASE_URL is set, else the JSONL log rehydrated into memory), run `fn`, and
 * always close both — so a CLI trust/distrust writes to the very log the daemon
 * reads. Loads .env first so DATABASE_URL / CORELLIA_EVENTS_PATH are honored.
 */
async function withStores(
  fn: (stores: {
    store: Awaited<ReturnType<typeof buildStore>>['store'];
    patterns: Awaited<ReturnType<typeof buildPatternStore>>['patterns'];
  }) => Promise<number>,
): Promise<number> {
  loadDotEnv();
  const { store, close: closeStore } = buildStore();
  const { patterns, close: closePatterns } = await buildPatternStore(store);
  try {
    return await fn({ store, patterns });
  } finally {
    await closePatterns();
    await closeStore();
  }
}

/** Run `commission` with a pool on DATABASE_URL when there is one, so `--queue` can use it. */
async function commission(): Promise<number> {
  loadDotEnv();
  const url = process.env['DATABASE_URL'];
  const pool = url ? new pg.Pool({ connectionString: url }) : undefined;
  try {
    const { code } = await runCommission(parseCommissionArgs(rest), io, process.env, {
      repoSlug: deriveRepoSlug,
      ...(pool ? { enqueue: (input, repo) => enqueueJob(pool, input, repo) } : {}),
    });
    return code;
  } finally {
    await pool?.end();
  }
}

async function main(): Promise<number> {
  switch (command) {
    case 'commission':
      return commission();
    case 'logs': {
      const args = parseLogsArgs(rest);
      const { code, stop } = await runLogs(args, io, process.env);
      if (stop) {
        // Follow mode: hold the process open until the user interrupts.
        await new Promise<void>((resolve) => {
          process.on('SIGINT', () => {
            stop();
            resolve();
          });
        });
      }
      return code;
    }
    case 'label': {
      loadDotEnv();
      const { code } = await runLabel(parseLabelArgs(rest), io, openEventLog);
      return code;
    }
    case 'calibrate': {
      const { code } = await runCalibrate(parseCalibrateArgs(rest), io);
      return code;
    }
    case 'patterns':
      return withStores(({ patterns }) => runPatternsList(patterns, io));
    case 'trust':
      return withStores(({ store, patterns }) =>
        runTrust('trusted', parseTrustArgs(rest), patterns, store, io),
      );
    case 'distrust':
      return withStores(({ store, patterns }) =>
        runTrust('provisional', parseTrustArgs(rest), patterns, store, io),
      );
    case 'conform': {
      const { code } = await runConform(parseConformArgs(rest), io, process.env);
      return code;
    }
    case 'memory':
      return withStores(({ store }) => runMemory(parseMemoryArgs(rest), [store, sharedStoreBeside(store)], io));
    case 'consolidate':
      return withStores(({ store }) =>
        runConsolidate(
          parseConsolidateArgs(rest),
          [store, sharedStoreBeside(store)],
          () => {
            const { registry } = buildLiveRegistry();
            return { registry, brain: buildLiveBrain() };
          },
          io,
        ),
      );
    case 'replay': {
      loadDotEnv();
      const { code } = await runReplay(parseReplayArgs(rest), io, openEventLog);
      return code;
    }
    case undefined:
      io.error('corellia: no command given');
      io.error(`  commands: ${COMMANDS}`);
      return 2;
    default:
      io.error(`corellia: unknown command "${command}"`);
      io.error(`  commands: ${COMMANDS}`);
      return 2;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    io.error(`corellia: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
