import { ANY_REPO, type Fleet } from '../factory';

type Repo = Fleet['repos'][number];

/**
 * The repos the form offers: those that are enabled, or that a worker is pinned
 * to, and that the reader may write to. It only spares them a refusal. The
 * control plane decides, from GitHub's own answer, when the commission arrives.
 */
export function commissionable(repos: readonly Repo[], reader: { factoryAdmin: boolean }): Repo[] {
  return repos
    .filter(({ repo, registration }) => repo !== ANY_REPO && (registration === undefined || registration.status === 'ready'))
    .filter(({ permission }) => reader.factoryAdmin || permission === 'write' || permission === 'admin');
}
