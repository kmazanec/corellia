import { describe, expect, it } from 'vitest';

import { safeHref } from '../src/lib/safe-href';

describe('safeHref', () => {
  it('links an ordinary https page', () => {
    expect(safeHref('https://github.com/acme/widgets/pull/42')).toBe('https://github.com/acme/widgets/pull/42');
  });

  it.each([
    'javascript:alert(1)',
    ' javascript:alert(1)',
    'java\nscript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'blob:https://github.com/x',
    'http://github.com/acme/widgets/pull/42',
    '//evil.example/x',
    '/api/auth/logout',
    'https://github.com@evil.example/acme',
    'https://user:secret@example.com/',
    'not a url',
    '',
  ])('leaves %j as text', (url) => {
    expect(safeHref(url)).toBeNull();
  });

  it('shows a look-alike host by its real name', () => {
    expect(safeHref('https://gіthub.com/')).toMatch(/^https:\/\/xn--/);
  });
});
