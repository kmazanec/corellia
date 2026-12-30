/** Work the factory proposes, and a person's decisions on it (ADR-055). */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { Job } from '../factory';
import { api, json } from './client';
import { upsertJob } from './live';

export const PROPOSAL_STATES = { open: 'Open', approved: 'Accepted', rejected: 'Rejected' } as const;
export type ProposalState = keyof typeof PROPOSAL_STATES;

export function isProposalState(value: unknown): value is ProposalState {
  return typeof value === 'string' && Object.hasOwn(PROPOSAL_STATES, value);
}

/** Proposals change without a person asking, so a page left open keeps up. */
const REFRESH_MS = 30_000;
const PROPOSALS = ['proposals'] as const;

export function useProposals(state: ProposalState) {
  return useQuery({
    queryKey: [...PROPOSALS, 'list', state],
    queryFn: async () => (await json(await api.proposals.$get({ query: { state } }))).proposals,
    refetchInterval: REFRESH_MS,
  });
}

export function useProposal(proposalId: string) {
  return useQuery({
    queryKey: [...PROPOSALS, 'one', proposalId],
    queryFn: async () => (await json(await api.proposals[':proposalId'].$get({ param: { proposalId } }))).proposal,
    refetchInterval: REFRESH_MS,
  });
}

export type Proposal = NonNullable<ReturnType<typeof useProposal>['data']>;
export type AcceptRequest = Parameters<(typeof api.proposals)[':proposalId']['accept']['$post']>[0]['json'];
type RejectRequest = Parameters<(typeof api.proposals)[':proposalId']['reject']['$post']>[0]['json'];

export function useAcceptProposal(proposalId: string) {
  const queryClient = useQueryClient();
  const readAgain = useReadAgain();
  return useMutation({
    mutationFn: async (decision: AcceptRequest) => (await json(await api.proposals[':proposalId'].accept.$post({ param: { proposalId }, json: decision }))).job as Job,
    onSuccess: (job) => upsertJob(queryClient, job),
    onSettled: readAgain,
  });
}

export function useRejectProposal(proposalId: string) {
  const readAgain = useReadAgain();
  return useMutation({
    mutationFn: async (decision: RejectRequest) => json(await api.proposals[':proposalId'].reject.$post({ param: { proposalId }, json: decision })),
    onSettled: readAgain,
  });
}

/** Whatever became of a decision: one that was refused may mean the proposal has changed. */
function useReadAgain() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: PROPOSALS });
}
