/**
 * Where a finding belongs in `docs/`, as data (ADR-035).
 *
 * Four kinds of statement, four homes. What a finding means is the author's call;
 * what is checked here is whether the document they chose is the kind they say
 * it is: its `type`, its place, and the sections that make it that kind.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseFrontmatter } from './issue-backlog.js';

export interface FindingRoute {
  /** The statement that belongs here. */
  finding: string;
  /** The document's `type`. */
  type: 'adr' | 'issue' | 'iteration' | 'log';
  /** Its path under `docs/`, for a reader. */
  home: string;
  path: RegExp;
  /** `## ` sections that make a document this kind. */
  requires: readonly string[];
  /** `## ` sections that belong to another kind, and which one. */
  belongsElsewhere: Readonly<Record<string, FindingRoute['type']>>;
}

export const FINDING_ROUTES: readonly FindingRoute[] = [
  {
    finding: 'a design decision later work must respect',
    type: 'adr',
    home: 'adrs/ADR-NNN-<slug>.md',
    path: /^adrs\/ADR-\d{3}-[^/]+\.md$/,
    requires: ['Decision'],
    belongsElsewhere: { 'Acceptance hint': 'issue' },
  },
  {
    finding: 'work that is not done: a bug, an idea, a follow-on',
    type: 'issue',
    home: 'issues/<slug>.md',
    path: /^issues\/[^/]+\.md$/,
    requires: ['Problem', 'Acceptance hint'],
    belongsElsewhere: { Decision: 'adr' },
  },
  {
    finding: 'how a piece of work unfolded, with its evidence',
    type: 'iteration',
    home: 'iterations/YYYY-MM-DD-HH-<slug>/index.md',
    path: /^iterations\/\d{4}-\d{2}-\d{2}-\d{2}-[^/]+\/[^/]+\.md$/,
    requires: [],
    belongsElsewhere: { 'Acceptance hint': 'issue' },
  },
  {
    finding: 'that work landed: a short dated entry pointing at the record that has the detail',
    type: 'log',
    home: 'log.md',
    path: /^log\.md$/,
    requires: [],
    belongsElsewhere: {},
  },
];

/** A broken docs rule. `file` is relative to the docs root. */
export interface DocViolation {
  file: string;
  rule: string;
  detail: string;
}

/** Check every document against the route its `type` or its place puts it on. */
export function checkDocRouting(docsRoot: string): DocViolation[] {
  return markdownFiles(docsRoot).flatMap((file) => {
    const lines = readFileSync(join(docsRoot, file), 'utf-8').split('\n');
    const type = parseFrontmatter(lines).get('type');
    const byType = FINDING_ROUTES.find((route) => route.type === type);
    if (byType !== undefined) return byType.path.test(file) ? sectionViolations(file, lines, byType) : [misplaced(file, byType)];
    return type !== undefined && type !== '' ? foreignType(file, type) : [];
  });
}

function misplaced(file: string, route: FindingRoute): DocViolation {
  return {
    file,
    rule: 'route-place',
    detail: `\`type: ${route.type}\` is for ${route.finding}, and lives at docs/${route.home}`,
  };
}

/** ADR and issue directories hold only their own kind; an iteration's may hold its plans too. */
function foreignType(file: string, type: string): DocViolation[] {
  if (file.endsWith('/index.md')) return [];
  const route = FINDING_ROUTES.find((r) => (r.type === 'adr' || r.type === 'issue') && file.startsWith(`${r.type}s/`));
  if (route === undefined) return [];
  return [{ file, rule: 'route-type', detail: `docs/${route.type}s/ holds \`type: ${route.type}\` documents only; this one is \`type: ${type}\`` }];
}

function sectionViolations(file: string, lines: readonly string[], route: FindingRoute): DocViolation[] {
  const has = (heading: string): boolean => lines.some((line) => new RegExp(`^## ${heading}\\b`).test(line));
  const missing = route.requires.filter((heading) => !has(heading));
  const foreign = Object.entries(route.belongsElsewhere).filter(([heading]) => has(heading));
  return [
    ...missing.map((heading) => ({
      file,
      rule: 'route-section',
      detail: `a \`type: ${route.type}\` document needs a "## ${heading}" section`,
    })),
    ...foreign.map(([heading, type]) => {
      const home = FINDING_ROUTES.find((r) => r.type === type)!;
      return { file, rule: 'route-section', detail: `"## ${heading}" states ${home.finding}; that belongs at docs/${home.home}` };
    }),
  ];
}

/** Every `.md` file under `docsRoot`, relative to it and with forward slashes; empty when there is no such directory. */
export function markdownFiles(docsRoot: string): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(join(docsRoot, dir), { withFileTypes: true }).flatMap((entry) => {
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) return walk(path);
      return entry.isFile() && entry.name.endsWith('.md') ? [path] : [];
    });
  try {
    return walk('').sort();
  } catch {
    return [];
  }
}
