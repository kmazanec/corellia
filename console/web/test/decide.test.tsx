import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { Decide } from '../src/views/proposal/Decide';
import { PROPOSAL } from './proposal-fixture';

const idle = { isPending: false, error: null, mutate: () => {}, reset: () => {} } as never;

it('opens the sheet that rejects from outside the form that accepts, so that sending one does not send the other', () => {
  const page = renderToStaticMarkup(<Decide latest={PROPOSAL} accept={idle} reject={idle} onAccepted={() => {}} />);
  const [, id, inside, after] = /<form[^>]* id="([^"]+)"[^>]*>(.*)<\/form>(.*)/s.exec(page) ?? [];
  expect(inside).toContain('What should exist when it is done');
  expect(inside).not.toContain('Reject');
  expect(after).toContain('>Reject</button>');
  expect(after).toMatch(new RegExp(`<button[^>]* form="${id}"[^>]*>Accept and queue it`));
});
