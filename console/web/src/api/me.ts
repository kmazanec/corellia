/**
 * Who this browser is signed in as, and the ways in: GitHub once the factory has
 * its App, the operator token before that and for whoever sets the App up.
 */

import { useMutation, useQuery } from '@tanstack/react-query';

import { api, json } from './client';
import { setToken, useAdmissionVersion } from './token';

export function useMe() {
  const version = useAdmissionVersion();
  return useQuery({ queryKey: ['me', version], queryFn: async () => json(await api.me.$get()) });
}

export type Me = NonNullable<ReturnType<typeof useMe>['data']>;
export type Viewer = NonNullable<Me['viewer']>;

const NOBODY: Viewer = { kind: 'user', user: null, factoryAdmin: false, orgs: [] };

/** Whoever is signed in. While that is not known, it is somebody who may do nothing. */
export const useViewer = (): Viewer => useMe().data?.viewer ?? NOBODY;

export function useSignOut() {
  return useMutation({
    mutationFn: async () => api.auth.logout.$post(),
    onSettled: () => setToken(null),
  });
}

/** Leave for GitHub to create the App. GitHub takes the manifest only as a submitted form. */
export function useCreateApp() {
  return useMutation({
    mutationFn: async (organization: string) => json(await api.setup['github-app'].$post({ json: organization === '' ? {} : { organization } })),
    onSuccess: ({ action, manifest }) => {
      // The person comes back signed in with GitHub, which a kept token would mask.
      setToken(null);
      const form = Object.assign(document.createElement('form'), { method: 'post', action });
      form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'manifest', value: manifest }));
      document.body.append(form);
      form.submit();
    },
  });
}

/** Leave for GitHub to sign in as a factory admin, on the strength of the operator token. */
export function useClaimAdmin() {
  return useMutation({
    mutationFn: async () => json(await api.setup.claim.$post()),
    onSuccess: ({ signInUrl }) => {
      setToken(null);
      window.location.assign(signInUrl);
    },
  });
}
