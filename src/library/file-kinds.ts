/** What a changed file is, judged by its path: test code, program source, or a contract. */

import { wordsOf } from './words.js';

const JS_SOURCE = /\.[cm]?[jt]sx?$/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rb|rs|java|kt|kts|scala|swift|c|h|cc|cpp|hpp|cs|php|dart|ex|exs|lua)$/i;
const TEST_DIR = /(?:^|\/)(?:tests?|specs?|__tests__|e2e)\//i;
const TEST_NAME = /[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+$/i;
const TEST_SUPPORT_DIR = /(?:^|\/)(?:__mocks__|fixtures|testdata)\//i;

const MANIFEST =
  /(?:^|\/)(?:package\.json|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(?:\.kts)?|requirements[\w-]*\.txt|(?:docker-)?compose[\w.-]*\.ya?ml)$/i;
const SCHEMA = /\.(?:proto|graphqls?|gql|prisma|avsc|xsd|d\.ts)$|(?:^|\/)(?:openapi|swagger)\.[^/]+$/i;
const CONTRACT_WORDS = new Set(['contract', 'contracts', 'schema', 'schemas', 'migration', 'migrations', 'types']);

export function isJsSource(path: string): boolean {
  return JS_SOURCE.test(path);
}

export function isSource(path: string): boolean {
  return SOURCE.test(path);
}

/** A source file that holds tests. */
export function isTestFile(path: string): boolean {
  return isSource(path) && (TEST_NAME.test(path) || TEST_DIR.test(path)) && !TEST_SUPPORT_DIR.test(path);
}

/** Anything that exists for tests, fixtures and mocks included. */
export function isTestCode(path: string): boolean {
  return TEST_NAME.test(path) || TEST_DIR.test(path) || TEST_SUPPORT_DIR.test(path);
}

/** A file other modules build against: a manifest, a schema, or shared types. */
export function isContractFile(path: string): boolean {
  if (isTestCode(path)) return false;
  if (MANIFEST.test(path) || SCHEMA.test(path)) return true;
  return path.split('/').some((segment) => wordsOf(segment).some((word) => CONTRACT_WORDS.has(word)));
}
