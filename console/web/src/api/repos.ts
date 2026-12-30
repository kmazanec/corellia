/** The repo registry (ADR-054): which repos take jobs, and what their admins settled. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { accepted, api, json } from './client';
import { FLEET_KEY } from './live';
import { PULL_REQUESTS_KEY } from './pull-requests';

const AVAILABLE = ['repos', 'available'] as const;
const repoKey = (slug: string) => ['repos', 'registered', slug] as const;

/** Repos the reader reaches through the App that are not taking jobs. */
export function useAvailableRepos() {
  return useQuery({ queryKey: AVAILABLE, queryFn: async () => (await json(await api.repos.available.$get())).repos });
}

export type AvailableRepo = NonNullable<ReturnType<typeof useAvailableRepos>['data']>[number];

export function useRepo(slug: string) {
  return useQuery({ queryKey: repoKey(slug), queryFn: async () => (await json(await api.repos[':owner'][':name'].$get({ param: paramOf(slug) }))).repo });
}

export type RegisteredRepo = NonNullable<ReturnType<typeof useRepo>['data']>;
export type RepoChange = Parameters<(typeof api.repos)[':owner'][':name']['$patch']>[0]['json'];

export function useEnableRepo() {
  const settled = useRepoSettled();
  return useMutation({ mutationFn: async (repo: string) => (await json(await api.repos.$post({ json: { repo } }))).repo, onSuccess: settled });
}

export function useConfigureRepo(slug: string) {
  const settled = useRepoSettled();
  return useMutation({
    mutationFn: async (change: RepoChange) => (await json(await api.repos[':owner'][':name'].$patch({ param: paramOf(slug), json: change }))).repo,
    onSuccess: settled,
  });
}

export function useDisableRepo(slug: string) {
  const settled = useRepoSettled();
  return useMutation({ mutationFn: async () => (await json(await api.repos[':owner'][':name'].disable.$post({ param: paramOf(slug) }))).repo, onSuccess: settled });
}

export function useSyncRepo(slug: string) {
  const settled = useRepoSettled();
  return useMutation({ mutationFn: async () => (await json(await api.repos[':owner'][':name'].sync.$post({ param: paramOf(slug) }))).repo, onSuccess: settled });
}

export const removeRepo = async (slug: string): Promise<void> => accepted(await api.repos[':owner'][':name'].$delete({ param: paramOf(slug) }));

/** Remove a repo. `leave` goes somewhere that does not show it, before what is known of it is dropped. */
export function useRemoveRepo(slug: string, leave: () => Promise<void>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => removeRepo(slug),
    onSuccess: async () => {
      await leave();
      queryClient.removeQueries({ queryKey: repoKey(slug) });
      await Promise.all([AVAILABLE, FLEET_KEY, PULL_REQUESTS_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    },
  });
}

/** Show a repo as an answer says it now stands, and read the lists it is in again. */
function useRepoSettled() {
  const queryClient = useQueryClient();
  return (repo: RegisteredRepo) => {
    queryClient.setQueryData(repoKey(repo.slug), repo);
    return Promise.all([AVAILABLE, FLEET_KEY, PULL_REQUESTS_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  };
}

function paramOf(slug: string): { owner: string; name: string } {
  const [owner = '', name = ''] = slug.split('/');
  return { owner, name };
}
