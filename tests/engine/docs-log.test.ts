import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appendLogEntry } from '../../src/engine/docs-log.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'corellia-docs-log-'));
  mkdirSync(join(root, 'docs'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const LOG = ['# Log', '', 'What this file is.', '', '## 2026-03-02 (evening)', '', '- March.', '', '## 2026-01-01', '', '- January.', ''];

function after(date: string, lines = LOG): string[] {
  writeFileSync(join(root, 'docs', 'log.md'), lines.join('\n'));
  appendLogEntry(root, date, '- New.');
  return readFileSync(join(root, 'docs', 'log.md'), 'utf-8').split('\n');
}

describe('appendLogEntry', () => {
  it('puts a new newest date after the introduction', () => {
    expect(after('2026-04-01')).toEqual([...LOG.slice(0, 4), '## 2026-04-01', '', '- New.', '', ...LOG.slice(4)]);
  });

  it('puts a date between its neighbours', () => {
    expect(after('2026-02-01')).toEqual([...LOG.slice(0, 8), '## 2026-02-01', '', '- New.', '', ...LOG.slice(8)]);
  });

  it('adds to the top of the section the date already has', () => {
    expect(after('2026-03-02')).toEqual([...LOG.slice(0, 6), '- New.', ...LOG.slice(6)]);
  });

  it.each([
    ['older than every section', '2025-12-31', LOG],
    ['the first ever', '2026-01-01', ['# Log', '']],
  ])('puts a date that is %s last', (_name, date, lines) => {
    expect(after(date, lines)).toEqual([...lines.slice(0, -1), '', `## ${date}`, '', '- New.', '']);
  });

  it('leaves a repo without a log alone', () => {
    expect(() => appendLogEntry(root, '2026-01-01', '- New.')).not.toThrow();
  });
});
