/** An org's spend this month and the caps on it (ADR-063). A cap of null is no cap. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { accepted, api, json } from './client';
import { orgKey } from './orgs';

export function useSpend(orgId: string) {
  return useQuery({ queryKey: [...orgKey(orgId), 'spend'], queryFn: async () => json(await api.orgs[':orgId'].spend.$get({ param: { orgId } })) });
}

export type OrgSpend = NonNullable<ReturnType<typeof useSpend>['data']>;

/** What a cap is on: everything the org spends, what it spends on the operator's key, or one person's jobs. */
export type Capped = { on: 'org' } | { on: 'house-key' } | { on: 'user'; login: string };

export function useSetCap(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ capped, capUsd }: { capped: Capped; capUsd: number | null }) => accepted(await putCap(orgId, capped, capUsd)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orgKey(orgId) }),
  });
}

function putCap(orgId: string, capped: Capped, capUsd: number | null) {
  const org = api.orgs[':orgId'];
  const body = { capUsd };
  switch (capped.on) {
    case 'org':
      return org['spend-cap'].$put({ param: { orgId }, json: body });
    case 'house-key':
      return org['house-key-spend-cap'].$put({ param: { orgId }, json: body });
    case 'user':
      return org['user-spend-caps'][':login'].$put({ param: { orgId, login: capped.login }, json: body });
  }
}
