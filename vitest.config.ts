import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup-env.ts'],
    // One process per file: a suite that sets process.env cannot leak it into
    // another suite running beside it.
    pool: 'forks',
    isolate: true,
    // The deadline exists to catch a hang, not to measure speed. Tests that
    // spawn git or a daemon take a second alone and many seconds on a loaded CI
    // runner, so the limit is sized for the loaded machine. Give a test its own
    // timeout only to raise this one.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Run-output mirrors (commission:run copies returned file artifacts under
    // out/, including test files) and factory worktrees are records, not suite
    // members — without these excludes vitest picks their test files up.
    exclude: ['**/node_modules/**', 'out/**', '.corellia/**', '.claude/**'],
  },
});
