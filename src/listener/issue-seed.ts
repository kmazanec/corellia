/**
 * Reading an OKF `type: issue` file as the seed of a commission.
 *
 * The reading is all-or-nothing: either every part a commission needs is there,
 * or the result lists everything that is missing, so the author fixes the issue
 * once instead of one refusal at a time.
 */

import { parseFrontmatter } from '../library/issue-backlog.js';

export interface IssueSeed {
  slug: string;
  title: string;
  status: string;
  problem: string;
  proposedDirection: string;
  /** The `## Acceptance hint` section, one entry per bullet when it is a list. */
  acceptance: string[];
  /** The `## Resolution` section of an issue some work has already landed on. */
  resolution?: string;
}

/** `scope` is reported either way, so a refusal can name every gap at once. */
export type IssueReading =
  | { ok: true; seed: IssueSeed; scope: string[] }
  | { ok: false; missing: string[]; scope: string[] };

const REQUIRED_FIELDS = ['title', 'kind', 'severity', 'status'] as const;

/** Text that holds a section open without saying anything: `TBD`, `todo`, `<fill in>`, `...`. */
const PLACEHOLDER = /^(tbd|tba|todo|n\/?a|none|\?+|\.{3}|…|<[^>]*>)[.!]?$/i;

export function readIssueSeed(slug: string, content: string): IssueReading {
  const lines = content.split(/\r?\n/);
  const frontmatter = parseFrontmatter(lines);
  // `scope: [path, …]` is optional: an issue may leave it to whoever commissions it.
  const scope = flowList(frontmatter.get('scope') ?? '');
  if (frontmatter.size === 0) return { ok: false, missing: ['YAML frontmatter with `type: issue`'], scope };

  const field = (name: string): string => unquote(frontmatter.get(name) ?? '');
  const missing: string[] = [];
  if (field('type') !== 'issue') missing.push(`frontmatter \`type: issue\` (it says "${field('type')}")`);
  for (const name of REQUIRED_FIELDS) {
    if (field(name) === '') missing.push(`frontmatter field \`${name}\``);
  }

  const sections = readSections(lines);
  const requireSection = (heading: string): string => {
    const body = sections.get(heading);
    if (body === undefined) missing.push(`section \`## ${heading}\``);
    else if (body === '' || PLACEHOLDER.test(body)) missing.push(`text under \`## ${heading}\``);
    return body ?? '';
  };
  const problem = requireSection('Problem');
  const proposedDirection = requireSection('Proposed direction');
  const acceptance = requireSection('Acceptance hint');

  if (missing.length > 0) return { ok: false, missing, scope };
  const resolution = sections.get('Resolution');
  return {
    ok: true,
    scope,
    seed: {
      slug,
      title: field('title'),
      status: field('status'),
      problem,
      proposedDirection,
      acceptance: splitCriteria(acceptance),
      ...(resolution ? { resolution } : {}),
    },
  };
}

/** Body text by `## ` heading. A heading inside a code fence is content, not structure. */
function readSections(lines: readonly string[]): Map<string, string> {
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = [];
      if (!sections.has(heading[1]!)) sections.set(heading[1]!, current);
    } else {
      current?.push(line);
    }
  }
  return new Map([...sections].map(([name, body]) => [name, body.join('\n').trim()]));
}

/** One criterion per top-level bullet when the section is a plain list; otherwise the section as one. */
function splitCriteria(section: string): string[] {
  const items: string[] = [];
  for (const line of section.split('\n')) {
    const bullet = /^(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) items.push(bullet[1]!.trim());
    else if (line.trim() === '') continue;
    else if (items.length > 0 && /^\s/.test(line)) items.push(`${items.pop()!} ${line.trim()}`);
    else return [section.replace(/\s+/g, ' ').trim()];
  }
  return items;
}

/** A single-line YAML flow list, `[a, "b"]`. */
function flowList(raw: string): string[] {
  const inner = /^\[(.*)\]$/.exec(raw.trim())?.[1] ?? '';
  return inner.split(',').map((item) => unquote(item.trim())).filter((item) => item !== '');
}

function unquote(value: string): string {
  const double = /^"(.*)"$/.exec(value)?.[1];
  if (double !== undefined) return double.replace(/\\"/g, '"');
  return /^'(.*)'$/.exec(value)?.[1] ?? value;
}
