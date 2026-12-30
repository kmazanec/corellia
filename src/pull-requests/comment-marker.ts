/**
 * How the factory knows its own comments on a pull request (ADR-066). Everything
 * it posts there, a revision's answers and the control plane's notices alike,
 * carries this line, which GitHub does not show. A comment with it is never taken
 * for a reviewer's, even when it was posted with a person's token.
 */
export const FACTORY_COMMENT_MARKER = '<!-- corellia:answer -->';

/** Whether a comment is the factory's own. One that only quotes the factory is not. */
export function isFactoryComment(body: string): boolean {
  return body.split('\n').some((line) => line.includes(FACTORY_COMMENT_MARKER) && !/^\s*>/.test(line));
}
