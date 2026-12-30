import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { FileView } from '../src/views/artifacts/Changes';
import { DiffLines } from '../src/views/artifacts/Diff';

const lines = (patch: string, cut = false) => renderToStaticMarkup(<DiffLines path="src/a.ts" patch={patch} cut={cut} />);
/** Each line of the table as a reader of the page meets it, without colour. */
const rows = (page: string) => [...page.matchAll(/<tr data-kind="\w+">(.*?)<\/tr>/g)].map(([, row]) => [...row!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(([, cell]) => cell!.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')));

describe('a file’s changed lines', () => {
  it('say added or removed with a sign and in words, and number each side', () => {
    expect(rows(lines('@@ -7,2 +7,2 @@\n same\n-old\n+new\n\\ No newline at end of file'))).toEqual([
      ['7', '7', '|', 'same'],
      ['8', '', '|−|removed|', 'old'],
      ['', '8', '|+|added|', 'new'],
      ['', '', '|', 'No newline at end of file'],
    ]);
  });

  it('are text, whatever they hold', () => {
    const page = lines('@@ -0,0 +1 @@\n+<img src=x onerror=alert(1)>');
    expect(page).not.toContain('<img');
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('say when they are only the start, and when there are none', () => {
    expect(lines('@@ -0,0 +1,900 @@\n+a', true)).toContain('too long to record');
    expect(lines('@@ -0,0 +1 @@\n+a')).not.toContain('too long to record');
    expect(lines('')).toContain('No line of it changed');
  });
});

describe('an opened file', () => {
  const view = (file: Partial<ComponentProps<typeof FileView>['file']>) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <FileView jobId="j" version={1} file={{ path: 'a.png', from: null, change: null, inScope: true, goalId: null, diff: null, ...file }} />
      </QueryClientProvider>,
    );

  it('offers the changed lines first, and the whole file only when a goal handed it up', () => {
    expect(view({ diff: 'whole', goalId: 'j.1' })).toMatch(/aria-pressed="true"[^>]*>What changed<.*aria-pressed="false"[^>]*>Whole file</);
    expect(view({ diff: 'cut' })).not.toContain('Whole file');
  });

  it('says why there are no lines to read', () => {
    expect(view({ diff: 'binary' })).toContain('It is not text');
    expect(view({ diff: 'credential-file' })).toContain('may hold credentials');
  });
});
