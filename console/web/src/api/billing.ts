/** Paying for the operator's model key (ADR-063): an org's side of it, and the factory's. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { leaveFor } from '../lib/leave-for';
import { accepted, api, json } from './client';
import { orgKey } from './orgs';

export function useBilling(orgId: string) {
  return useQuery({ queryKey: [...orgKey(orgId), 'billing'], queryFn: async () => json(await api.orgs[':orgId'].billing.$get({ param: { orgId } })) });
}

export type OrgBilling = NonNullable<ReturnType<typeof useBilling>['data']>;

/** Accept the offered markup and leave for the page that takes a payment method. */
export function useCheckout(orgId: string) {
  return useMutation({
    mutationFn: async (markupPercent: number) =>
      leaveFor((await json(await api.orgs[':orgId'].billing.checkout.$post({ param: { orgId }, json: { markupPercent } }))).url),
  });
}

/** Leave for the page with the org's payment method and invoices. */
export function useBillingPortal(orgId: string) {
  return useMutation({
    mutationFn: async () => leaveFor((await json(await api.orgs[':orgId'].billing.portal.$post({ param: { orgId } }))).url),
  });
}

export function useAcceptMarkup(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (markupPercent: number) => accepted(await api.orgs[':orgId'].billing.markup.$put({ param: { orgId }, json: { markupPercent } })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orgKey(orgId) }),
  });
}

const FACTORY_BILLING = ['factory-billing'] as const;

export function useFactoryBilling() {
  return useQuery({ queryKey: FACTORY_BILLING, queryFn: async () => json(await api.billing.$get()) });
}

export type FactoryBilling = NonNullable<ReturnType<typeof useFactoryBilling>['data']>;

export function useOfferMarkup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (markupPercent: number) => accepted(await api.billing.markup.$put({ json: { markupPercent } })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: FACTORY_BILLING }),
  });
}
