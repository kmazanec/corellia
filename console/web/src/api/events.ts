/** One event of a job, whole, for a reader who was sent a shortened one. */

import { useQuery } from '@tanstack/react-query';

import { api, json } from './client';

export function useWholeEvent(jobId: string, seq: number) {
  return useQuery({
    queryKey: ['event', jobId, seq],
    queryFn: async () => (await json(await api.jobs[':jobId'].events[':seq'].$get({ param: { jobId, seq: String(seq) } }))).event,
    // The log never changes what it holds, and a large event is let go of as soon as it is closed.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
}
