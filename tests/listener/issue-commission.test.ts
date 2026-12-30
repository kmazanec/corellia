/**
 * Commissioning from the backlog: a complete issue becomes a commission that
 * carries its acceptance criteria and its source, and one that is not complete
 * is refused with everything it lacks named.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { commissionFromIssue, type IssueCommissionRequest } from '../../src/listener/issue-commission.js';
import { sourceIssueOf } from '../../src/library/issue-provenance.js';
import { issueText, repoWithIssues, type IssueParts } from './issue-fixture.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function repo(parts: IssueParts = {}): string {
  const { root, remove } = repoWithIssues({ 'add-widget': issueText(parts) });
  cleanups.push(remove);
  return root;
}

const commission = (root: string, request: Partial<IssueCommissionRequest> = {}) =>
  commissionFromIssue(root, { slug: 'add-widget', ...request }, { newSuffix: () => 'abc123' });

async function refusal(root: string, request: Partial<IssueCommissionRequest> = {}): Promise<string> {
  const result = await commission(root, request);
  if (result.ok) throw new Error('expected a refusal');
  return result.message;
}

describe('commissionFromIssue', () => {
  it('carries the acceptance criteria, the scope, and the source issue', async () => {
    const result = await commission(repo());

    expect(result).toMatchObject({
      ok: true,
      input: {
        id: 'issue-add-widget-abc123',
        title: 'Add a "widget" tool',
        scope: ['src/widget/', 'tests/widget/'],
        spec: {
          constraints: ['Done when: A run produces a widget.', 'Done when: The widget has a test beside it.'],
        },
      },
    });
    const spec = result.ok ? (result.input.spec as { description: string }) : { description: '' };
    expect(spec.description).toContain('The factory cannot produce widgets.');
    expect(spec.description).toContain('Add a widget tool.');
    expect(sourceIssueOf(spec)).toBe('add-widget');
  });

  it('keeps an acceptance hint written as prose in one piece', async () => {
    const result = await commission(repo({ sections: { 'Acceptance hint': 'A run ships a widget,\nwith a test.' } }));
    expect(result).toMatchObject({ input: { spec: { constraints: ['Done when: A run ships a widget, with a test.'] } } });
  });

  it('names its own issue as the source even when the text quotes another annotation', async () => {
    const result = await commission(repo({ sections: { Problem: 'Commissions say `// from docs/issues/other.md`.' } }));
    expect(result.ok && sourceIssueOf(result.input.spec)).toBe('add-widget');
  });

  it('tells a partially fixed issue what has already landed', async () => {
    const result = await commission(
      repo({ frontmatter: { status: 'partially-fixed' }, sections: { Resolution: 'The parser landed; the tool remains.' } }),
    );
    expect(result.ok && (result.input.spec as { description: string }).description).toContain('the tool remains');
  });

  it("takes the caller's scope, ceiling, and intent over the issue's", async () => {
    const result = await commission(repo(), { scope: ['./lib/'], spendCeilingUsd: 4, intent: 'spike' });
    expect(result).toMatchObject({ input: { scope: ['lib/'], spendCeilingUsd: 4, intent: 'spike' } });
  });

  it('names everything a thin, unscoped issue lacks in one refusal', async () => {
    const message = await refusal(
      repo({
        frontmatter: { title: '', severity: undefined, scope: undefined },
        sections: { Problem: undefined, 'Proposed direction': 'TBD', 'Acceptance hint': '' },
      }),
    );
    for (const gap of [
      'frontmatter field `title`',
      'frontmatter field `severity`',
      'section `## Problem`',
      'text under `## Proposed direction`',
      'text under `## Acceptance hint`',
      'a scope',
    ]) {
      expect(message).toContain(gap);
    }
    expect(message).not.toContain('frontmatter field `kind`');
  });

  it.each([
    ['no frontmatter', '# Just a heading\n', 'YAML frontmatter'],
    ['another doc type', issueText({ frontmatter: { type: 'adr' } }), 'type: issue'],
  ])('refuses a file with %s', async (_name, text, expected) => {
    const root = repo();
    writeFileSync(join(root, 'docs', 'issues', 'add-widget.md'), text);
    expect(await refusal(root)).toContain(expected);
  });

  it('refuses an issue whose work has already landed', async () => {
    const root = repo({ frontmatter: { status: 'fixed-pending-live-proof' }, sections: { Resolution: 'All of it.' } });
    expect(await refusal(root)).toContain('nothing left to build');
  });

  it.each([[[]], [['']], [['.']], [['/etc']], [['../other']], [['src/../../other']]])(
    'refuses the scope %j',
    async (scope) => {
      expect(await refusal(repo(), { scope })).toContain('a scope');
    },
  );

  it.each(['../issue', '..%2fissue', 'a/b', '/etc/passwd', '.hidden', 'add-widget.md', '', 'a\0b'])(
    'refuses the slug %j without reading a file',
    async (slug) => {
      expect(await refusal(repo(), { slug })).toContain('an issue slug is');
    },
  );

  it('says when there is no such issue', async () => {
    expect(await refusal(repo(), { slug: 'ghost' })).toBe('there is no issue at docs/issues/ghost.md');
  });
});
