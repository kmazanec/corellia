/**
 * The docs rules beyond frontmatter: a finding sits in the home its document
 * claims, a catalog matches its directory, and the log reads newest first. Each
 * case breaks one rule in a small conformant tree.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { checkDocCatalogs } from '../../src/library/doc-catalogs.js';
import { checkDocLog } from '../../src/library/doc-log.js';
import { checkDocRouting, FINDING_ROUTES } from '../../src/library/doc-routing.js';

const RECORD = 'iterations/2026-01-02-03-widgets/index.md';

const CONFORMANT: Record<string, string> = {
  'index.md': '# Docs\n\n[prd](PRD.md) [log](log.md) [adrs](adrs/index.md) [iterations](iterations/index.md) [issues](issues/index.md)\n',
  'PRD.md': '---\ntype: prd\n---\n\n# PRD\n',
  'log.md': '# Log\n\nNewest first.\n\n## 2026-01-02\n\n- **Widgets** landed (ADR-001).\n\n## 2026-01-01 (late)\n\n- Resolved issue `old`.\n',
  'adrs/index.md': '# ADRs\n\n- [One](ADR-001-one.md)\n',
  'adrs/ADR-001-one.md': '---\ntype: adr\n---\n\n# ADR-001: One\n\n## Decision\n\nWidgets.\n',
  'iterations/index.md': '# Iterations\n\n| [w](2026-01-02-03-widgets/index.md) |\n',
  [RECORD]: '---\ntype: iteration\n---\n\nFrom [an issue](../../issues/resolved-since.md). [Plan](plan.md).\n',
  'iterations/2026-01-02-03-widgets/plan.md': '---\ntype: implement\n---\n',
  'issues/index.md': '# Issues\n',
  'issues/next.md': '---\ntype: issue\n---\n\n## Problem\n\nX.\n\n## Acceptance hint\n\nY.\n',
};

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'corellia-docs-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function docs(changes: Record<string, string> = {}): string {
  for (const [file, text] of Object.entries({ ...CONFORMANT, ...changes })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe('a conformant tree', () => {
  it('breaks no rule', () => {
    docs();
    expect(checkDocRouting(root)).toEqual([]);
    expect(checkDocCatalogs(root)).toEqual([]);
    expect(checkDocLog(root)).toEqual({ errors: [], warnings: [] });
  });

  it('is what a missing docs directory counts as', () => {
    const none = join(root, 'none');
    expect([checkDocRouting(none), checkDocCatalogs(none), checkDocLog(none).errors]).toEqual([[], [], []]);
  });
});

describe('where a finding goes', () => {
  it.each([
    ['an ADR outside adrs/', 'decision.md', 'type: adr', '## Decision', 'route-place', 'docs/adrs/ADR-NNN-<slug>.md'],
    ['an iteration outside a dated directory', 'iterations/widgets.md', 'type: iteration', '', 'route-place', 'docs/iterations/YYYY'],
    ['another type among the issues', 'issues/plan.md', 'type: plan', '', 'route-type', 'docs/issues/ holds `type: issue`'],
    ['an ADR that decides nothing', 'adrs/ADR-002-two.md', 'type: adr', '## Context', 'route-section', 'needs a "## Decision"'],
    ['an issue nobody could call done', 'issues/vague.md', 'type: issue', '## Problem', 'route-section', 'needs a "## Acceptance hint"'],
    [
      'an issue holding a decision', 'issues/decided.md', 'type: issue', '## Problem\n## Acceptance hint\n## Decision',
      'route-section', '"## Decision" states a design decision later work must respect; that belongs at docs/adrs/',
    ],
  ])('names the home of %s', (_name, file, frontmatter, body, rule, detail) => {
    docs({ [file]: `---\n${frontmatter}\n---\n\n${body}\n` });
    expect(checkDocRouting(root)).toEqual([{ file, rule, detail: expect.stringContaining(detail) }]);
  });

  it('has one home per kind of finding', () => {
    expect(FINDING_ROUTES.map((r) => r.type)).toEqual(['adr', 'issue', 'iteration', 'log']);
  });
});

describe('a catalog', () => {
  it('must list each document beside it and each catalog below it, and says what to add', () => {
    docs({
      'adrs/ADR-002-two.md': '---\ntype: adr\n---\n\n# ADR-002: Two\n\n## Decision\n',
      'iterations/2026-02-02-03-more/index.md': '# More\n',
      'iterations/index.md': '# Iterations\n\n`[more](2026-02-02-03-more/index.md)` is how to add one.\n[w](2026-01-02-03-widgets/index.md)\n',
    });
    expect(checkDocCatalogs(root)).toEqual([
      { file: 'adrs/index.md', rule: 'catalog-omits', detail: expect.stringContaining('[ADR-002: Two](ADR-002-two.md)') },
      { file: 'iterations/index.md', rule: 'catalog-omits', detail: expect.stringContaining('[More](2026-02-02-03-more/index.md)') },
    ]);
  });

  it('must not list a document that is gone', () => {
    docs({ 'adrs/index.md': '# ADRs\n\n- [One](ADR-001-one.md#decision)\n- [Two](ADR-002-two.md)\n' });
    expect(checkDocCatalogs(root)).toEqual([
      { file: 'adrs/index.md', rule: 'catalog-dead-link', detail: 'lists adrs/ADR-002-two.md, which does not exist' },
    ]);
  });
});

describe('the log', () => {
  it('must run newest first under date headings', () => {
    docs({ 'log.md': '# Log\n\n## 2026-01-01\n\n## 2026-01-02\n\n## Later\n' });
    expect(checkDocLog(root).errors).toEqual([
      { file: 'log.md', rule: 'log-order', detail: expect.stringContaining('2026-01-02 comes after 2026-01-01') },
      { file: 'log.md', rule: 'log-heading', detail: expect.stringContaining('"## Later"') },
    ]);
  });

  it('warns about an entry nobody can follow', () => {
    const entries = [
      '- **Something** got better in `src/a.ts`.',
      '- **Linked**\n  over ([two](iterations/x/index.md)) lines.',
      '- Fixed `next`, an open issue.',
      '- Fixed in 9bd1037.',
      '- Merged PR #12.',
      '- Iteration 7 landed.',
    ];
    docs({ 'log.md': `# Log\n\n- not an entry\n\n## 2026-01-01\n\n${entries.join('\n')}\n` });
    const { errors, warnings } = checkDocLog(root);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([{ file: 'log.md', rule: 'log-reference', detail: expect.stringMatching(/^line 7: /) }]);
  });
});
