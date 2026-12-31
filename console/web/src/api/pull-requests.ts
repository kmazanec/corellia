/** The pull requests the factory opened, and what a person tells it to do about one (ADR-066). */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import type { Job } from '../factory';
import { api, json } from './client';
import { JOBS_KEY } from './live';

/** For what no stream tells of: a pull request that was just opened, and pages that follow no jobs. */
const REFRESH_MS = 30_000;
export const PULL_REQUESTS_KEY = ['pull-requests'] as const;

/** Those the reader may see, open ones first; only those on `repo`, when one is given. */
export function usePullRequests(repo?: string) {
  return useQuery({
    queryKey: [...PULL_REQUESTS_KEY, 'list', repo ?? null],
    queryFn: async () => (await json(await api['pull-requests'].$get({ query: repo === undefined ? {} : { repo } }))).pullRequests,
    refetchInterval: REFRESH_MS,
  });
}

/** Those a job opened, and the one it revises. */
export function useJobPullRequests(jobId: string) {
  return useQuery({
    queryKey: [...PULL_REQUESTS_KEY, 'job', jobId],
    queryFn: async () => json(await api.jobs[':jobId']['pull-requests'].$get({ param: { jobId } })),
    refetchInterval: REFRESH_MS,
  });
}

export type PullRequest = NonNullable<ReturnType<typeof usePullRequests>['data']>[number];
export type Revision = NonNullable<NonNullable<ReturnType<typeof useJobPullRequests>['data']>['revision']>;
export type ReviewItem = Revision['items'][number];

/**
 * Read them all again as soon as a job behind one of `pullRequests` has moved, as
 * far as the page's streams tell. What happens to a pull request is logged under
 * the job that opened it, and a revision moves with its own job.
 */
export function useKeptCurrent(pullRequests: readonly PullRequest[] | undefined): void {
  const { data: jobs } = useQuery<Job[]>({ queryKey: JOBS_KEY, enabled: false });
  useReadAgainOn(pullRequests === undefined || jobs === undefined ? null : newsOf(pullRequests, jobs));
}

/** Read them all again whenever `news` changes; null while there is none to compare. */
export function useReadAgainOn(news: string | null): void {
  const queryClient = useQueryClient();
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (news === null || news === last.current) return;
    if (last.current !== null) void queryClient.invalidateQueries({ queryKey: PULL_REQUESTS_KEY });
    last.current = news;
  }, [news, queryClient]);
}

/** What `jobs` say of the pull requests, equal for as long as nothing has happened to one. */
export function newsOf(pullRequests: readonly PullRequest[], jobs: readonly Job[]): string {
  const byId = new Map(jobs.map((job) => [job.jobId, job]));
  return JSON.stringify(pullRequests.map(({ openedBy, revisions }) => [byId.get(openedBy)?.lastSeq, ...revisions.map((r) => byId.get(r.jobId)?.status)]));
}

export function useStopPullRequest({ openedBy, number }: PullRequest) {
  const readAgain = useReadAgain();
  return useMutation({
    mutationFn: async () => json(await api.jobs[':jobId']['pull-requests'][':number'].stop.$post({ param: { jobId: openedBy, number: String(number) } })),
    onSettled: readAgain,
  });
}

/** Have the factory go on, with `allowUsd` more to spend when that is given. */
export function useResumePullRequest({ openedBy, number }: PullRequest) {
  const readAgain = useReadAgain();
  return useMutation({
    mutationFn: async (allowUsd: number | null) =>
      json(await api.jobs[':jobId']['pull-requests'][':number'].resume.$post({ param: { jobId: openedBy, number: String(number) }, json: allowUsd === null ? {} : { allowUsd } })),
    onSettled: readAgain,
  });
}

/** Whatever became of it: one that was refused may mean the pull request has changed. */
function useReadAgain() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: PULL_REQUESTS_KEY });
}
