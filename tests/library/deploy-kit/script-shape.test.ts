import { describe, expect, it } from 'vitest';
import { guardProblem, healthCheckProblem } from '../../../src/library/deploy-kit/script-shape.js';
import { SCRIPT } from './kit-fixture.js';

const edit = (from: string, to: string): string => {
  expect(SCRIPT).toContain(from);
  return SCRIPT.replace(from, to);
};

describe('guardProblem', () => {
  it('accepts the documented guard and its single-bracket form', () => {
    expect(guardProblem(SCRIPT)).toBeNull();
    expect(guardProblem(edit('[[ "${1:-}" != "--confirm-deploy" ]]', '[ "${1:-}" != "--confirm-deploy" ]'))).toBeNull();
  });

  it.each([
    ['no errexit', edit('set -euo pipefail', 'set -u')],
    ['work before the guard', edit('if [[', 'host-cli login\nif [[')],
    ['work hidden in an option line', edit('set -euo pipefail', 'set -euo pipefail; host-cli deploy')],
    ['a substitution before the guard', edit('if [[', 'X=$(host-cli deploy)\nif [[')],
    ['an inverted condition', edit('!=', '==')],
    ['a different flag', edit('!= "--confirm-deploy"', '!= "--yes"')],
    ['a weakened condition', edit(']]; then', ']] && false; then')],
    ['a zero exit', edit('exit 64', 'exit 0')],
    ['no exit', edit('  exit 64\n', '')],
    ['an else branch', edit('exit 64\nfi', 'exit 64\nelse\n  true\nfi')],
    ['work in the refusal', edit('echo "Refusing', 'host-cli deploy\n  echo "Refusing')],
    ['a substitution in the refusal', edit('without --confirm-deploy." >&2', '$(host-cli deploy)" >&2')],
    ['backticks in the refusal', edit('without --confirm-deploy." >&2', '`host-cli deploy`" >&2')],
    ['a chained command in the refusal', edit('." >&2', '." >&2; host-cli deploy')],
    ['a line that only looks continued', edit('." >&2\n', '." >&2 \\ \n  host-cli deploy\n')],
    ['a line ending in an escaped backslash', edit('." >&2\n', '." >&2 \\\\\n  host-cli deploy\n')],
    ['a comment that only looks continued', edit('  exit 64\n', '  # then \\\n  host-cli deploy\n  exit 64\n')],
    ['a substitution behind mixed quotes', edit('echo "Refusing to deploy', `echo "it's $(host-cli deploy) isn't`)],
  ])('rejects %s', (_label, script) => {
    expect(guardProblem(script)).not.toBeNull();
  });
});

describe('healthCheckProblem', () => {
  const problem = (script: string) => healthCheckProblem(script, '/healthz');

  it('accepts a retry loop, a URL held in a variable, and a single check', () => {
    expect(problem(SCRIPT)).toBeNull();
    expect(
      problem(edit('for attempt', 'HEALTH_URL="${APP_URL}/healthz"\nfor attempt').replace('"${APP_URL}/healthz" >', '"$HEALTH_URL" >')),
    ).toBeNull();
    const single = SCRIPT.slice(0, SCRIPT.indexOf('for attempt'));
    expect(
      problem(`${single}echo "If the next line fails, roll back: host-cli rollback"\ncurl -fsS "\${APP_URL}/healthz"\necho "Live. To roll back: host-cli rollback"\n`),
    ).toBeNull();
  });

  it.each([
    ['no curl', edit('curl --fail', 'ping'), /no health check/],
    ['a curl that ignores HTTP errors', edit('--fail ', ''), /no health check/],
    ['the wrong path', edit('/healthz" >', '/" >'), /no health check/],
    ['a printed curl', edit('if curl --fail --silent --show-error --max-time 10 "${APP_URL}/healthz" >/dev/null; then', 'echo "curl --fail ${APP_URL}/healthz"\nif true; then'), /no health check/],
    ['nothing deployed first', edit('host-cli deploy --config deploy/service.yaml\n', ''), /nothing is deployed/],
    ['work after the check', edit('exit 1\n', 'host-cli promote\nexit 1\n'), /must come last/],
    ['a failure that exits zero', edit('\nexit 1\n', '\nexit 0\n'), /non-zero/],
    ['a swallowed failure', edit(SCRIPT.slice(SCRIPT.indexOf('for attempt')), 'curl -f "${APP_URL}/healthz" || true\necho "roll back"\n'), /non-zero/],
    ['no rollback advice', edit('Roll back with: host-cli rollback shop', 'Good luck.'), /roll back/],
  ])('rejects %s', (_label, script, reason) => {
    expect(problem(script)).toMatch(reason);
  });
});
