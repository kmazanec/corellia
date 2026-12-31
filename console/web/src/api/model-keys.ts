/** An org's model keys (ADR-054). What the control plane sends back is never more than a key's last four characters. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { Job } from '../factory';
import { accepted, api, json } from './client';
import { orgKey, ORGS_KEY } from './orgs';

export function useModelKeys(orgId: string) {
  return useQuery({ queryKey: [...orgKey(orgId), 'model-keys'], queryFn: async () => json(await api.orgs[':orgId']['model-keys'].$get({ param: { orgId } })) });
}

export type ModelKeys = NonNullable<ReturnType<typeof useModelKeys>['data']>;
export type ModelKey = ModelKeys['keys'][number];
export type ModelProvider = ModelKey['provider'];

/** How often to look for the key of a job that a worker has taken and not yet given one. */
const AWAIT_KEY_MS = 10_000;

/** The key a job last ran on. Each claim settles it anew, so it is read again for each. */
export function useJobKey({ jobId, status, queue }: Job) {
  return useQuery({
    queryKey: ['job-model-key', jobId, status, queue?.attempts],
    queryFn: async () => json(await api.jobs[':jobId']['model-key'].$get({ param: { jobId } })),
    refetchInterval: ({ state }) => (status === 'running' && state.data?.source === null ? AWAIT_KEY_MS : false),
  });
}

export type JobKey = NonNullable<ReturnType<typeof useJobKey>['data']>;

/**
 * Store a key. `form` is read as the request is made and what it holds goes only
 * into the request body: a mutation's arguments are kept in the query client, so
 * a key is not to be one of them.
 */
export function useSetModelKey(orgId: string, provider: ModelProvider, form: () => { key: string; label: string }) {
  const settled = useKeysSettled(orgId);
  return useMutation({
    mutationFn: async () => {
      const { key, label } = form();
      await accepted(await api.orgs[':orgId']['model-keys'][':provider'].$put({ param: { orgId, provider }, json: { key, ...(label === '' ? {} : { label }) } }));
    },
    onSuccess: settled,
  });
}

export function useRemoveModelKey(orgId: string) {
  const settled = useKeysSettled(orgId);
  return useMutation({
    mutationFn: async (provider: ModelProvider) => accepted(await api.orgs[':orgId']['model-keys'][':provider'].$delete({ param: { orgId, provider } })),
    onSuccess: settled,
  });
}

/** Let the org's jobs run on the operator's key for free, or stop letting them. Factory admins only. */
export function useAllowHouseKey(orgId: string) {
  const settled = useKeysSettled(orgId);
  return useMutation({
    mutationFn: async (allowed: boolean) => accepted(await api.orgs[':orgId']['house-key'].$put({ param: { orgId }, json: { allowed } })),
    onSuccess: settled,
  });
}

/** Which key an org uses decides who pays, so everything shown of the org is read again. */
function useKeysSettled(orgId: string) {
  const queryClient = useQueryClient();
  return () => Promise.all([orgKey(orgId), ORGS_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}
