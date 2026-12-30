/**
 * The reserved `index.md`: a catalog of the directory it sits in (ADR-035).
 *
 * A catalog that leaves a document out hides it, and one that lists a document
 * that is gone misleads, so both are errors. The fix is always an edit to the
 * catalog, and the message gives the line. `docs/issues/index.md` carries status
 * columns too and has its own, stricter check in issue-backlog.ts.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import { markdownFiles, type DocViolation } from './doc-routing.js';

export function checkDocCatalogs(docsRoot: string): DocViolation[] {
  const files = markdownFiles(docsRoot);
  const catalogs = files.filter((file) => posix.basename(file) === 'index.md' && file !== 'issues/index.md');
  return catalogs.flatMap((catalog) => {
    const links = linkedPaths(catalog, readFileSync(join(docsRoot, catalog), 'utf-8'));
    return [...omissions(docsRoot, catalog, files, links), ...deadLinks(docsRoot, catalog, links)];
  });
}

/** Siblings of the catalog and the catalogs one level down, none of which may go unlisted. */
function omissions(docsRoot: string, catalog: string, files: readonly string[], links: ReadonlySet<string>): DocViolation[] {
  const dir = posix.dirname(catalog);
  return files
    .filter((file) => file !== catalog)
    .filter((file) => posix.dirname(file) === dir || (posix.basename(file) === 'index.md' && posix.dirname(posix.dirname(file)) === dir))
    .filter((file) => !links.has(file))
    .map((file) => ({
      file: catalog,
      rule: 'catalog-omits',
      detail: `does not list ${file}; add a link such as [${titleOf(join(docsRoot, file))}](${posix.relative(dir, file)})`,
    }));
}

/**
 * Entries that are gone. Only links into the catalog's own directory are
 * entries: a record may still name an issue that has since been resolved.
 */
function deadLinks(docsRoot: string, catalog: string, links: ReadonlySet<string>): DocViolation[] {
  const dir = posix.dirname(catalog);
  return [...links]
    .filter((path) => (dir === '.' ? !path.startsWith('../') : path.startsWith(`${dir}/`)))
    .filter((path) => !existsSync(join(docsRoot, path)))
    .map((path) => ({ file: catalog, rule: 'catalog-dead-link', detail: `lists ${path}, which does not exist` }));
}

/** Relative link targets, resolved against the docs root. Links shown as code are examples, not links. */
function linkedPaths(catalog: string, text: string): Set<string> {
  const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const targets = [...prose.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!.split('#')[0]!);
  return new Set(
    targets
      .filter((target) => target !== '' && !/^[a-z][a-z+.-]*:/i.test(target))
      .map((target) => posix.join(posix.dirname(catalog), target)),
  );
}

function titleOf(path: string): string {
  return /^# (.+)$/m.exec(readFileSync(path, 'utf-8'))?.[1]?.trim() ?? posix.basename(path, '.md');
}
