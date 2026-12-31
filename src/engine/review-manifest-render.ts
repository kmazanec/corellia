/**
 * Renders a review manifest as a pull-request section. What a reviewer must not miss
 * comes first: removed exports, removed test cases, and out-of-scope files. Every list
 * is bounded, and a list that was cut says how many entries it left out.
 */

import type { ReviewManifest, SymbolDelta } from '../contract/review.js';
import { isJsSource, isSource, isTestFile } from '../library/file-kinds.js';
import { testCases } from '../library/test-cases.js';

const MAX_WARNINGS_LISTED = 40;
const MAX_LISTED = 15;
const MAX_NAMES_PER_FILE = 10;
const MAX_NAME_LENGTH = 120;

const STATUS_LETTER = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' } as const;

/** `commit` is the one the manifest was computed from: a pull request can gain others after its body is written. */
export function renderReviewManifest(manifest: ReviewManifest, commit: string): string {
  const { files, symbols, contracts, tests } = manifest;
  const removedExports = bySymbol(symbols, 'removed');
  const outOfScope = files.filter((file) => !file.inScope);
  const testsNotCounted = tests.files.filter((path) => testCases(path, '') === null);
  const exportsNotCompared = files
    .map((file) => file.path)
    .filter((path) => isSource(path) && !isJsSource(path) && !isTestFile(path));

  return [
    '## Review manifest',
    `Computed from git and source text at commit ${commit}. A later commit is not in it.`,
    summaryLine(manifest),
    list('⚠️ Removed exports', removedExports, MAX_WARNINGS_LISTED),
    list(
      '⚠️ Removed or skipped test cases',
      (tests.removedCases ?? []).map(({ path, name }) => `${code(path)}: ${code(name)}`),
      MAX_WARNINGS_LISTED,
      tests.casesRemoved,
    ),
    list('⚠️ Outside the declared scope', outOfScope.map((file) => code(file.path)), MAX_WARNINGS_LISTED),
    list('Contract files changed', contracts.map(code)),
    list('Changed export signatures', bySymbol(symbols, 'changed')),
    list('Added exports', bySymbol(symbols, 'added')),
    list('Exports not compared (only TypeScript and JavaScript are)', exportsNotCompared.map(code)),
    list('Test cases not counted (only TypeScript, JavaScript, Python, and Go are)', testsNotCounted.map(code)),
    list(
      'Files',
      files.map((file) => `${STATUS_LETTER[file.status]} ${code(file.path)} +${file.additions}/-${file.deletions}`),
    ),
  ]
    .filter((section) => section !== '')
    .join('\n\n');
}

function summaryLine({ files, symbols, tests, scope, scopeConforms }: ReviewManifest): string {
  const sum = (counts: number[]): number => counts.reduce((total, count) => total + count, 0);
  const exportCount = (key: 'added' | 'removed' | 'changed'): number => sum(symbols.map((delta) => delta[key].length));
  const declared = scope.length === 0 ? 'none declared' : `${scopeConforms ? 'kept' : '**not kept**'} (${bounded(scope.map(code), MAX_LISTED).join(', ')})`;
  return [
    `**${files.length} files** +${sum(files.map((file) => file.additions))}/-${sum(files.map((file) => file.deletions))}`,
    `**exports** ${exportCount('added')} added, ${exportCount('removed')} removed, ${exportCount('changed')} changed`,
    `**test cases** ${tests.casesAdded} added, ${tests.casesRemoved} removed`,
    `**scope** ${declared}`,
  ].join(' · ');
}

function bySymbol(symbols: SymbolDelta[], key: 'added' | 'removed' | 'changed'): string[] {
  return symbols
    .filter((delta) => delta[key].length > 0)
    .map((delta) => {
      const max = key === 'removed' ? MAX_WARNINGS_LISTED : MAX_NAMES_PER_FILE;
      return `${code(delta.path)}: ${bounded(delta[key].map(code), max).join(', ')}`;
    });
}

function list(title: string, entries: string[], max = MAX_LISTED, count = entries.length): string {
  if (count === 0) return '';
  return `**${title}** (${count})\n${bounded(entries, max).map((entry) => `- ${entry}`).join('\n')}`;
}

function bounded(entries: string[], max: number): string[] {
  return entries.length <= max ? entries : [...entries.slice(0, max), `…and ${entries.length - max} more`];
}

/** Names come from source text, so they are quoted as code and cannot add markup. */
function code(text: string): string {
  const plain = text.replace(/\s+/g, ' ').replace(/`/g, "'").trim();
  return `\`${plain.length > MAX_NAME_LENGTH ? `${plain.slice(0, MAX_NAME_LENGTH)}…` : plain}\``;
}
