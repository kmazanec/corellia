/**
 * The deterministic gate on `prepare-deploy`. The factory holds no deploy
 * grant, so these checks read the kit and never run it; `bash -n` parses the
 * script without executing a line of it.
 *
 * Like the scaffold gate, every check reads the worktree rather than the
 * returned artifact, and so carries no prescription. A detail names a place and
 * never quotes what is there: it is written to the event log, and a kit under
 * inspection may hold the very secret this gate exists to stop.
 */

import type { DeterministicCheck } from '../../contract/goal-type.js';
import type { Goal } from '../../contract/goal.js';
import { isTestFile } from '../imports.js';
import { runCapturedProcess } from '../process-runner.js';
import { readWorktreeFile, worktreeFiles } from '../worktree-files.js';
import { parseConfig } from './config-syntax.js';
import { envReads, scriptEnvReads } from './env-reads.js';
import { guardProblem, healthCheckProblem } from './script-shape.js';
import { secretsInConfig, secretsInScript, secretsInText } from './secrets.js';
import { CONFIRM_FLAG, type DeploySpec } from './spec.js';

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|php|java|kt|cs|ex|exs)$/;

interface Kit {
  root: string;
  spec: DeploySpec;
  config: string;
  script: string;
  checklist: string;
}

/** A check over the whole kit: `inspect` returns the problem, or null when there is none. */
function kitCheck(
  name: string,
  passes: string,
  inspect: (kit: Kit) => string | null | Promise<string | null>,
): DeterministicCheck {
  return {
    name,
    async run(goal: Goal, _artifact, ctx) {
      if (ctx?.sandboxRoot === undefined) return { ok: false, detail: 'no sandbox to read the deploy kit from' };
      const root = ctx.sandboxRoot;
      const spec = goal.spec as DeploySpec;
      const read = (path: string): string | null => readWorktreeFile(root, path);
      const missing = [spec.configPath, spec.scriptPath, spec.checklistPath].filter((path) => read(path) === null);
      if (missing.length > 0) {
        return { ok: false, detail: `Deploy kit file(s) not written: ${missing.join(', ')}.` };
      }
      const problem = await inspect({
        root,
        spec,
        config: read(spec.configPath) ?? '',
        script: read(spec.scriptPath) ?? '',
        checklist: read(spec.checklistPath) ?? '',
      });
      return problem === null ? { ok: true, detail: passes } : { ok: false, detail: problem };
    },
  };
}

export const deployConfigParses = kitCheck('deploy-config-parses', 'The deploy config parses.', ({ spec, config }) => {
  try {
    parseConfig(spec.configPath, config);
    return null;
  } catch (err) {
    return `${spec.configPath} does not parse: ${err instanceof Error ? err.message : String(err)}`;
  }
});

export const deployScriptParses = kitCheck('deploy-script-parses', 'bash -n accepts the script.', async ({ root, spec }) => {
  const result = await runCapturedProcess({
    command: 'bash',
    args: ['-n', spec.scriptPath],
    cwd: root,
    shell: false,
    env: { PATH: process.env['PATH'] },
    timeLimitMs: 30_000,
  });
  // bash quotes the line it rejects, so only the line number is passed on.
  return result.ok
    ? null
    : `${spec.scriptPath}: bash -n finds a syntax error (${/line \d+/.exec(result.output)?.[0] ?? 'no line given'}).`;
});

/**
 * The guard is only as good as whoever holds the flag: a package script, test, or
 * CI job that passes it for the human would turn a merge or a test run into a
 * deploy. Only prose may name it.
 */
export const deployScriptGuarded = kitCheck(
  'deploy-script-guarded',
  `The script does nothing without ${CONFIRM_FLAG}, and nothing in the repo passes it.`,
  ({ root, spec, script }) => {
    const problem = guardProblem(script);
    if (problem !== null) return `${spec.scriptPath}: ${problem}`;
    const passing = worktreeFiles(root).filter(
      (path) =>
        path !== spec.scriptPath &&
        !path.endsWith('.md') &&
        readWorktreeFile(root, path)?.includes(CONFIRM_FLAG),
    );
    return passing.length === 0
      ? null
      : `Only a human may pass ${CONFIRM_FLAG}, but these files do: ${passing.join(', ')}.`;
  },
);

export const deployScriptProvesHealth = kitCheck(
  'deploy-script-proves-health',
  'The script ends on a health check that can fail and says how to roll back.',
  ({ spec, script }) => {
    const problem = healthCheckProblem(script, spec.healthPath);
    return problem === null ? null : `${spec.scriptPath}: ${problem}`;
  },
);

export const deployKitHoldsNoSecrets = kitCheck(
  'deploy-kit-holds-no-secrets',
  'No secret value in the kit.',
  ({ spec, config, script, checklist }) => {
    const found = [
      ...[...secretsInText(config), ...secretsInConfig(parsedOrNull(spec.configPath, config))]
        .map((where) => `${spec.configPath} ${where}`),
      ...secretsInScript(script).map((where) => `${spec.scriptPath} ${where}`),
      ...secretsInScript(checklist).map((where) => `${spec.checklistPath} ${where}`),
    ];
    return found.length === 0
      ? null
      : `Secret value(s) in the kit; name the variable, or write a <placeholder>: ${found.join('; ')}.`;
  },
);

/**
 * Every variable the app or the script reads is named in the checklist. A read
 * by a computed name cannot be listed for the author, so the checklist must name
 * the file instead: the human learns there is something to look up.
 */
export const deployChecklistListsEnv = kitCheck(
  'deploy-checklist-lists-env',
  'The checklist names every environment variable the app and script read.',
  ({ root, spec, script, checklist }) => {
    const kit = new Set([spec.configPath, spec.scriptPath, spec.checklistPath]);
    const names = new Set(scriptEnvReads(script));
    const dynamicFiles: string[] = [];
    for (const path of worktreeFiles(root)) {
      if (kit.has(path) || isTestFile(path) || !SOURCE_FILE.test(path)) continue;
      const reads = envReads(readWorktreeFile(root, path) ?? '');
      reads.names.forEach((name) => names.add(name));
      if (reads.dynamic) dynamicFiles.push(path);
    }
    const unlisted = [...names].sort().filter((name) => !new RegExp(`(?<!\\w)${name}(?!\\w)`).test(checklist));
    const unnamed = dynamicFiles.filter((path) => !checklist.includes(path));
    const problems = [
      ...(unlisted.length > 0 ? [`does not list: ${unlisted.join(', ')}`] : []),
      ...(unnamed.length > 0
        ? [`does not name the file(s) that read the environment by a computed name: ${unnamed.join(', ')}`]
        : []),
    ];
    return problems.length === 0 ? null : `${spec.checklistPath} ${problems.join('; and ')}.`;
  },
);

export const deployChecklistActionable = kitCheck(
  'deploy-checklist-actionable',
  'The checklist gives the deploy command and the rollback.',
  ({ spec, checklist }) => {
    const command = `bash ${spec.scriptPath} ${CONFIRM_FLAG}`;
    if (!checklist.includes(command)) return `${spec.checklistPath} must give the one command: ${command}`;
    const rollback = /^#+[^\n]*\broll(?:ing)?[ -]?back\b[^\n]*\n([\s\S]*?)(?=^#|(?![\s\S]))/im.exec(checklist)?.[1];
    return rollback !== undefined && rollback.includes('`')
      ? null
      : `${spec.checklistPath} must have a "Roll back" section that gives the command.`;
  },
);

export const deployKitChecks: DeterministicCheck[] = [
  deployConfigParses,
  deployScriptParses,
  deployScriptGuarded,
  deployScriptProvesHealth,
  deployKitHoldsNoSecrets,
  deployChecklistListsEnv,
  deployChecklistActionable,
];

function parsedOrNull(path: string, source: string): unknown {
  try {
    return parseConfig(path, source);
  } catch {
    return null; // deployConfigParses reports it; the text scan still covers the file.
  }
}
