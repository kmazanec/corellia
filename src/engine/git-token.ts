/**
 * Where the PR tools get their GitHub token, asked each time one is needed.
 *
 * A job that acts for an org brings a source good for its own repo only
 * (ADR-053). Everything else uses the operator's `GITHUB_TOKEN`.
 */

export type GitTokenResult = { ok: true; token: string } | { ok: false; reason: string };

export interface GitTokenSource {
  /**
   * The one GitHub repo (`owner/name`) the token works on. Null for an
   * operator's token, whose pushes follow the checkout's configured remote.
   */
  readonly repo: string | null;
  /** The token to use now, or why there is none. The reason never holds a secret. */
  token(): Promise<GitTokenResult>;
}

/** The operator's own token, read from `env` at each use so nothing holds a copy. */
export function operatorGitToken(env: Readonly<NodeJS.ProcessEnv> = process.env): GitTokenSource {
  return {
    repo: null,
    async token() {
      const token = env['GITHUB_TOKEN'] ?? '';
      return token === ''
        ? { ok: false, reason: 'GITHUB_TOKEN is not set in the engine environment. Set it before running live pushes.' }
        : { ok: true, token };
    },
  };
}
