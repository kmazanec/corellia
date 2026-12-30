import { ANY_REPO, type Fleet } from '../factory';

type Repo = Fleet['repos'][number];

/**
 * The repos the form offers: those a worker serves by name and the reader may
 * write to. It only spares them a refusal. The control plane decides, from
 * GitHub's own answer, when the commission arrives.
 */
export function commissionable(repos: readonly Repo[], reader: { factoryAdmin: boolean }): Repo[] {
  return repos.filter(({ repo, permission }) => repo !== ANY_REPO && (reader.factoryAdmin || permission === 'write' || permission === 'admin'));
}
