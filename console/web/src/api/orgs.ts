/** The orgs that installed the App: all of them for a factory admin, otherwise the reader's own. */

import { useQuery } from '@tanstack/react-query';

import { api, json } from './client';

export const ORGS_KEY = ['orgs'] as const;
/** Everything read about one org sits under this. */
export const orgKey = (orgId: string) => ['org', orgId] as const;

export function useOrgs() {
  return useQuery({ queryKey: ORGS_KEY, queryFn: async () => (await json(await api.orgs.$get())).orgs });
}

export type Org = NonNullable<ReturnType<typeof useOrgs>['data']>[number];
