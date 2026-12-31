/**
 * The deterministic gate on `scaffold-project`: the skeleton installs,
 * typechecks, and tests green in the tree's own sandbox, and its contract is
 * real enough for the next goal to build against.
 *
 * Every check reads the worktree, never the returned artifact: files count once
 * they are on disk. For the same reason none carries a prescription, which would
 * route to the repair rung, whose output is an artifact and not a file write.
 */

import type { CheckContext, DeterministicCheck } from '../contract/goal-type.js';
import { runScriptCheck } from './checks.js';
import { isTestFile } from './imports.js';
import type { ScaffoldSpec } from './scaffold-spec.js';
import { readWorktreeFile, worktreeFiles } from './worktree-files.js';

type CheckResult = Awaited<ReturnType<DeterministicCheck['run']>>;

const NO_SANDBOX: CheckResult = { ok: false, detail: 'no sandbox to inspect the scaffold in' };

/**
 * Every script the scaffold is responsible for is in the tree's declared set
 * and passes, in the order a fresh clone needs them. Stops at the first failure,
 * since each later one would only restate it.
 */
export const scaffoldScriptsGreen: DeterministicCheck = {
  name: 'scaffold-scripts-green',
  async run(goal, artifact, ctx) {
    const { scripts } = goal.spec as ScaffoldSpec;
    const ordered = [scripts.install, scripts.typecheck, scripts.test].filter((s) => s !== undefined);

    const undeclared = ordered.filter((name) => !(ctx?.declaredScriptNames ?? []).includes(name));
    if (undeclared.length > 0) {
      return {
        ok: false,
        detail:
          `Script(s) not declared for this tree: ${undeclared.join(', ')}. ` +
          `Declared: ${(ctx?.declaredScriptNames ?? []).join(', ') || '(none)'}.`,
      };
    }
    const hollow = hollowNpmScripts(ctx, [scripts.typecheck, scripts.test]);
    if (hollow.length > 0) {
      return {
        ok: false,
        detail:
          `package.json script(s) that cannot fail: ${hollow.join(', ')}. ` +
          `They must run the project's real typechecker and test runner.`,
      };
    }
    for (const name of ordered) {
      const result = await runScriptCheck(name).run(goal, artifact, ctx);
      if (!result.ok) return result;
    }
    return { ok: true, detail: `Green in order: ${ordered.join(', ')}.` };
  },
};

/** npm scripts whose whole command cannot fail, so a green run would prove nothing. */
function hollowNpmScripts(ctx: CheckContext | undefined, names: string[]): string[] {
  const manifest = ctx?.sandboxRoot === undefined ? null : readWorktreeFile(ctx.sandboxRoot, 'package.json');
  if (manifest === null) return [];
  let scripts: Record<string, unknown> = {};
  try {
    scripts = (JSON.parse(manifest) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return []; // npm itself rejects an unparseable manifest, with a better message.
  }
  return names.filter((name) => {
    const command = scripts[name];
    return typeof command === 'string' && /^(?:true|:|exit 0|echo\b[^&|;]*)?$/.test(command.trim());
  });
}

/** The contract file exists and exports every name the spec froze. */
export const scaffoldContractExported: DeterministicCheck = {
  name: 'scaffold-contract-exported',
  async run(goal, _artifact, ctx) {
    if (ctx?.sandboxRoot === undefined) return NO_SANDBOX;
    const { contract } = goal.spec as ScaffoldSpec;
    const source = readWorktreeFile(ctx.sandboxRoot, contract.path);
    if (source === null) {
      return {
        ok: false,
        detail: `Contract file "${contract.path}" does not exist; write it, exporting ${contract.exports.join(', ')}.`,
      };
    }
    const missing = contract.exports.filter((name) => !exportsName(contract.path, source, name));
    if (missing.length > 0) {
      return {
        ok: false,
        detail: `Contract file "${contract.path}" does not export: ${missing.join(', ')}.`,
      };
    }
    return { ok: true, detail: `"${contract.path}" exports ${contract.exports.join(', ')}.` };
  },
};

/** At least one test file names a contract export, so the green suite says something about it. */
export const scaffoldContractTested: DeterministicCheck = {
  name: 'scaffold-contract-tested',
  async run(goal, _artifact, ctx) {
    if (ctx?.sandboxRoot === undefined) return NO_SANDBOX;
    const root = ctx.sandboxRoot;
    const { contract } = goal.spec as ScaffoldSpec;
    const tests = worktreeFiles(root).filter(isTestFile);
    const user = tests.find((path) => {
      const source = readWorktreeFile(root, path) ?? '';
      return contract.exports.some((name) => word(name).test(source));
    });
    if (user !== undefined) return { ok: true, detail: `"${user}" exercises the contract.` };
    return {
      ok: false,
      detail:
        tests.length === 0
          ? 'The scaffold has no test file (looked for tests/, test/, *.test.*, *.spec.*).'
          : `No test uses a contract export (${contract.exports.join(', ')}).`,
    };
  },
};

/**
 * Whether `source` exports `name`, by the module rules its extension implies.
 * Languages without a rule here fall back to "names it"; their typecheck and the
 * test that uses the name carry the rest.
 */
function exportsName(path: string, source: string, name: string): boolean {
  const id = escapeRegExp(name);
  if (/\.[cm]?[jt]sx?$/.test(path)) {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    const declared = new RegExp(
      `^[^\\S\\n]*export\\s+(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?` +
        `(?:const\\s+enum|const|let|var|function\\*?|class|interface|type|enum|namespace)\\s+${id}(?![\\w$])`,
      'm',
    );
    const listed = new RegExp(`^[^\\S\\n]*export\\s+(?:type\\s+)?\\{[^}]*?(?<![\\w$])${id}\\s*(?:,|\\})`, 'm');
    return declared.test(code) || listed.test(code);
  }
  if (path.endsWith('.py')) {
    return new RegExp(`^(?:(?:async\\s+)?def|class)\\s+${id}\\b|^${id}\\s*[:=]`, 'm').test(source);
  }
  return word(name).test(source);
}

function word(name: string): RegExp {
  return new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
