/** What is left of a model's words when they are posted. */

import { expect, it } from 'vitest';

import { plainWords } from '../../src/engine/posted-words.js';

const posted = (text: string): string => plainWords(text, 'acme/widgets');
/** As a person sees it. */
const shown = (text: string): string => posted(text).replaceAll('\u200b', '');

it.each([
  ['a mention', 'Ask @ada, or \\@ada.', /@\w/],
  ['a mention by its code', 'Ask &#64;ada or &commat;ada.', /&[#\w]/],
  ['a picture', '![x](https://evil.example/p.png?d=secret)', /!\[|\]\(|https:\/\//],
  ['a tag', '<img src="https://evil.example/p.png"> </details> <!-- hidden -->', /<[a-z/!]/i],
  ['an address in angle brackets', '<https://evil.example>', /<h|https:\/\//],
  ['a link under other words', '[Approve](https://evil.example/login) [here]( //evil.example )', /\]\(/],
  ['a link with its address further down', '[Approve][1]\n\n[1]:\n  https://evil.example/login', /\]:|https:\/\//],
  ['an address by itself', 'See https://evil.example, _http://evil.example_ and _www.evil.example.', /\w:\/\/|www\./],
  ['a link to somewhere else on GitHub', '[Approve](https://github.com/login/oauth/authorize?client_id=1)', /\]\(|https:\/\//],
  ['a link that leads out of the repo', '[x](https://github.com/acme/widgets/../../login) https://github.com/acme/widgets/%2E%2e/other', /\]\(|https:\/\//],
  ['a link to a repo named like it', 'https://github.com/acme/widgets-2/pull/1', /https:\/\//],
  ['a command to a bot', 'Fixed.\n  /merge', /\/merge/],
])('breaks %s, and shows what was written', (_what, text, live) => {
  expect(text).toMatch(live);
  expect(posted(text)).not.toMatch(live);
  expect(shown(text)).toBe(text);
});

it.each([
  'The limit is 10, as `limit < max && !done` says; see src/limiter.ts:3.',
  'It is the same as in [the first change](https://github.com/acme/widgets/pull/12#discussion_r7).',
  'See https://github.com/Acme/widgets/blob/main/README.md and `items[0]`.',
])('leaves alone: %s', (text) => {
  expect(posted(text)).toBe(text);
});
