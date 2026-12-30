import { describe, expect, it } from 'vitest';
import { asksForPassing } from '../../src/library/repair-request.js';

describe('asksForPassing', () => {
  it.each([
    ['test', 'Fix the failing tests'],
    ['test', 'Get `npm test` green again'],
    ['test', 'The unit tests must pass.'],
    ['test', 'Our test suite is broken; restore it.'],
    ['test', 'Make CI pass'],
    ['typecheck', 'Resolve the remaining type errors in src/tax'],
    ['typecheck', 'Type-check is red on main'],
    ['lint', 'Repair lint'],
    ['test:e2e', 'Done means the e2e run is green.'],
  ])('hears that %s has to pass in "%s"', (script, text) => {
    expect(asksForPassing(text, script)).toBe(true);
  });

  it.each([
    ['test', 'Print a receipt for a basket'],
    ['test', 'Fix the rounding bug in the receipt, and add a test for it'],
    ['test', 'Add a receipt page. Include tests.'],
    ['typecheck', 'Return the right type of receipt'],
    ['lint', 'Fix the failing tests'],
  ])('does not hear that about %s in "%s"', (script, text) => {
    expect(asksForPassing(text, script)).toBe(false);
  });
});
