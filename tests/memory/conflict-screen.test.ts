import { describe, expect, it } from 'vitest';
import { suspectContradiction } from '../../src/memory/conflict-screen.js';

describe('the contradiction screen', () => {
  it.each([
    ['Run the integration tests in parallel', 'Never run the integration tests in parallel', 'polarity'],
    ['Generated clients are committed to the repo', "Don't commit generated clients", 'polarity'],
    ['Avoid mocking the event store in tests', 'Mock the event store in tests', 'polarity'],
    [
      'Deliveries must be idempotent because the worker retries them',
      'Deliveries need not be idempotent because the worker never retries them',
      'polarity',
    ],
    ['Read the tenant from the token, not the header', 'Read the tenant from the header, not the token', 'shifted'],
    ['Run migrations before seeding the database', 'Run migrations after seeding the database', 'opposed'],
    ['The strict flag is required for schema validation', 'The strict flag is optional for schema validation', 'opposed'],
    ['The gateway times out after 30 seconds', 'The gateway times out after 90 seconds', 'value'],
    ['Install packages with npm in this workspace', 'Install packages with pnpm in this workspace', 'swapped'],
  ])('suspects "%s" against "%s"', (a, b, signal) => {
    expect(suspectContradiction(a, b)?.signal).toBe(signal);
    expect(suspectContradiction(b, a)?.signal).toBe(signal);
  });

  it.each([
    // The same thing said again.
    ['Never commit generated clients', 'Generated clients must not be committed'],
    ['The gateway times out after 30 seconds', 'After 30 seconds the gateway times out'],
    // Different subjects, whatever their polarity.
    ['Never run the integration tests in parallel', 'The invoice total is stored in minor units'],
    ['Never commit generated clients', 'Commit the lockfile with every dependency change'],
    ['Webhooks are delivered at least once', 'Sessions expire after 30 minutes'],
  ])('lets "%s" stand beside "%s"', (a, b) => {
    expect(suspectContradiction(a, b)).toBeNull();
  });
});
