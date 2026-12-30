import { expect, it } from 'vitest';

import { leaveFor } from '../src/lib/leave-for';

it('goes to an https page and to nothing else', () => {
  const visited: string[] = [];
  const go = (href: string) => void visited.push(href);
  leaveFor('https://checkout.example.com/c/1#frag', go);
  for (const url of ['http://checkout.example.com/c/1', 'javascript:alert(1)', '/orgs/1', 'https://us:er@checkout.example.com/', '']) expect(() => leaveFor(url, go), url).toThrow(/not a safe address/);
  expect(visited).toEqual(['https://checkout.example.com/c/1#frag']);
});
