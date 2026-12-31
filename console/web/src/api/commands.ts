/**
 * Operator commands, as mutations through the typed client. Each response is
 * the job's new view, written straight into the job-list cache.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { Job } from '../factory';
import { api, json } from './client';
import { upsertJob } from './live';

export type CommissionRequest = Parameters<typeof api.jobs.$post>[0]['json'];

export function useCommission() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (req: CommissionRequest) => (await json(await api.jobs.$post({ json: req }))).job as Job,
    onSuccess: (job) => upsertJob(queryClient, job),
  });
}

export function useAnswer(jobId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (answer: string) => (await json(await api.jobs[':jobId'].answer.$post({ param: { jobId }, json: { answer } }))).job as Job,
    onSuccess: (job) => upsertJob(queryClient, job),
  });
}

export function useCancel(jobId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => (await json(await api.jobs[':jobId'].cancel.$post({ param: { jobId } }))).job as Job,
    onSuccess: (job) => upsertJob(queryClient, job),
  });
}
