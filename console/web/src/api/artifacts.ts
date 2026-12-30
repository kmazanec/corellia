/** What a job produced, and the bodies and diffs of single files, fetched when they are opened. */

import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { api, json } from './client';

/** How often a job that is still running is asked for what it has produced so far. */
const REFRESH_MS = 5_000;

/** Whether a job is over, so that what it has produced is all it will. */
export function hasEnded(job: { status: string }): boolean {
  return ['done', 'failed', 'blocked', 'interrupted', 'cancelled'].includes(job.status);
}

export function useJob(jobId: string) {
  return useQuery({
    queryKey: ['job', jobId],
    queryFn: async () => (await json(await api.jobs[':jobId'].$get({ param: { jobId } }))).job,
    refetchInterval: ({ state }) => (state.data && hasEnded(state.data) ? false : REFRESH_MS),
  });
}

/** `lastSeq` is the newest event the reader knows of: the artifacts are read again when it moves. */
export function useArtifacts(jobId: string, lastSeq: number | undefined) {
  return useQuery({
    queryKey: ['artifacts', jobId, lastSeq],
    queryFn: async () => json(await api.jobs[':jobId'].artifacts.$get({ param: { jobId } })),
    enabled: lastSeq !== undefined,
    placeholderData: keepPreviousData,
  });
}

/** One body. `version` changes when the goal emits again. */
export function useArtifactBody(jobId: string, goalId: string, path: string | undefined, version: number | string) {
  return useQuery({
    queryKey: ['artifact-body', jobId, goalId, path, version],
    queryFn: async () => json(await api.jobs[':jobId'].artifacts.body.$get({ param: { jobId }, query: path === undefined ? { goalId } : { goalId, path } })),
  });
}

/** The lines the job changed in one file. `version` changes when the job has news. */
export function useFileDiff(jobId: string, path: string, version: number | string) {
  return useQuery({
    queryKey: ['artifact-diff', jobId, path, version],
    queryFn: async () => json(await api.jobs[':jobId'].artifacts.diff.$get({ param: { jobId }, query: { path } })),
  });
}
