/**
 * A script the commission declares is part of what it asked for. These trees run
 * the real loop over scripts whose verdict depends on what the builder wrote.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { buildScript, childPlan, commissionFor, fixtureRepo, frontDoor, splitInto } from '../helpers/commission-tree.js';

/** Passes once `src/receipt.js` contains `needle`. */
const requires = (needle: string): string =>
  [
    "import { existsSync, readFileSync } from 'node:fs';",
    "const text = existsSync('src/receipt.js') ? readFileSync('src/receipt.js', 'utf-8') : '';",
    `if (!text.includes(${JSON.stringify(needle)})) { console.error('no ${needle}'); process.exit(1); }`,
    '',
  ].join('\n');

const CHECKS = { 'checks/unit.mjs': requires('receipt'), 'checks/smoke.mjs': requires('TOTAL') };
const SCRIPTS = { unit: 'checks/unit.mjs', smoke: 'checks/smoke.mjs' };
const WITHOUT_TOTAL = { 'src/receipt.js': 'export const receipt = () => "";\n' };
const WITH_TOTAL = { 'src/receipt.js': 'export const receipt = () => "TOTAL";\n' };
/** What the author froze: the smoke check is left out. */
const AUTHORED = { unit: { script: 'unit' } } as const;

let remove: () => void = () => {};
afterEach(() => remove());

function repoWithChecks(): string {
  const fixture = fixtureRepo(CHECKS);
  remove = fixture.remove;
  return fixture.repo;
}

describe('the scripts a commission declares', () => {
  it('hold the tree when the frozen criteria never mention them', async () => {
    const door = frontDoor(repoWithChecks(), buildScript(AUTHORED, [WITHOUT_TOTAL]));
    const report = await door.listener.commission(commissionFor({ declaredScripts: SCRIPTS }));

    expect(report.blockers.join('\n')).toContain('declared-script:smoke');
    const assessed = await door.eventsOf('round-assessed');
    expect(assessed.map((event) => event.outcome)).not.toContain('done');
    expect(assessed[0]).toMatchObject({ passingCount: 1, criteriaTotal: 2, diffDigest: ['unmet:declared-script:smoke'] });
  });

  it('are met by a later round, each counted once', async () => {
    const door = frontDoor(repoWithChecks(), buildScript(AUTHORED, [WITHOUT_TOTAL, WITH_TOTAL]));
    const report = await door.listener.commission(commissionFor({ declaredScripts: SCRIPTS }));

    expect(report.blockers).toEqual([]);
    expect((await door.eventsOf('round-assessed')).at(-1)).toMatchObject({
      passingCount: 2,
      criteriaTotal: 2,
      outcome: 'done',
    });
  });

  it('do not hold the tree when the commission offers them as optional', async () => {
    const door = frontDoor(repoWithChecks(), buildScript(AUTHORED, [WITHOUT_TOTAL]));
    const report = await door.listener.commission(
      commissionFor({ declaredScripts: SCRIPTS, optionalChecks: ['smoke'] }),
    );
    expect(report.blockers).toEqual([]);
  });

  it('do not include the engine’s own defaults', async () => {
    const door = frontDoor(repoWithChecks(), buildScript(AUTHORED, [WITHOUT_TOTAL]), {
      sandbox: { declaredScripts: SCRIPTS },
    });
    expect((await door.listener.commission(commissionFor())).blockers).toEqual([]);
  });

  it('never stand in for criteria nobody wrote', async () => {
    const script = buildScript(AUTHORED, [WITH_TOTAL]);
    script.decide = { 'deliver-intent': [splitInto(childPlan('build-0', 'implement'))] };
    const door = frontDoor(repoWithChecks(), script);
    const report = await door.listener.commission(commissionFor({ declaredScripts: SCRIPTS }));
    expect(report.blockers.join('\n')).toContain('No acceptance criterion was assessed');
    expect((await door.eventsOf('round-assessed')).every((event) => event.criteriaTotal === 0)).toBe(true);
  });
});
