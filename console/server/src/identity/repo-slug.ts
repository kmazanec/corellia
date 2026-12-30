/**
 * GitHub repo names as the console accepts them.
 *
 * A slug reaches GitHub API paths and decides whose access applies, so only the
 * exact `owner/name` shape GitHub itself allows is taken: nothing that could add
 * a path segment, a query, or an encoded separator. GitHub compares names without
 * regard to case, so access lookups do too.
 */

const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

export interface RepoSlug {
  owner: string;
  name: string;
}

/** The slug's parts, or null when it is not a well-formed `owner/name`. */
export function parseRepoSlug(raw: string): RepoSlug | null {
  const [owner, name, ...rest] = raw.split('/');
  if (owner === undefined || name === undefined || rest.length > 0) return null;
  if (!OWNER.test(owner) || !NAME.test(name) || name === '.' || name === '..') return null;
  return { owner, name };
}

/** The form two spellings of one repo share. */
export const repoKey = (slug: string): string => slug.toLowerCase();

/** Whether `login` names an account GitHub could have: safe to place in a URL path. */
export const isAccountLogin = (login: string): boolean => OWNER.test(login);
