/** A repo on disk with one issue in its backlog, for the suites that commission from one. */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface IssueParts {
  frontmatter?: Record<string, string | undefined>;
  sections?: Record<string, string | undefined>;
}

const FRONTMATTER: Record<string, string> = {
  type: 'issue',
  title: '"Add a \\"widget\\" tool"',
  description: 'One line.',
  tags: '[widget]',
  timestamp: '2026-01-01',
  status: 'open',
  kind: 'idea',
  severity: 'medium',
  scope: '[src/widget/, "tests/widget/"]',
};

const SECTIONS: Record<string, string> = {
  Problem: 'The factory cannot produce widgets.',
  Evidence: 'The roadmap asks for them.',
  'Proposed direction': 'Add a widget tool.',
  'Acceptance hint': '- A run produces a widget.\n- The widget has a test\n  beside it.',
};

/** Issue text with the given parts replaced, or left out when set to undefined. */
export function issueText(parts: IssueParts = {}): string {
  const frontmatter = Object.entries({ ...FRONTMATTER, ...parts.frontmatter }).filter(([, v]) => v !== undefined);
  const sections = Object.entries({ ...SECTIONS, ...parts.sections }).filter(([, v]) => v !== undefined);
  return [
    '---',
    ...frontmatter.map(([k, v]) => `${k}: ${v}`),
    '---',
    '',
    '# Add a widget tool',
    '',
    ...sections.flatMap(([heading, body]) => [`## ${heading}`, body!, '']),
  ].join('\n');
}

/** A temp repo whose docs/issues/ holds `issues`, keyed by slug. */
export function repoWithIssues(issues: Record<string, string>): { root: string; remove: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'corellia-issue-repo-'));
  mkdirSync(join(root, 'docs', 'issues'), { recursive: true });
  for (const [slug, text] of Object.entries(issues)) {
    writeFileSync(join(root, 'docs', 'issues', `${slug}.md`), text, 'utf-8');
  }
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
}
