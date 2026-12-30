/** How each goal type does, over the jobs this reader may see. */

import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { api, json } from './client';

export const WINDOWS = { '24h': 'Day', '7d': 'Week', '30d': '30 days', all: 'All time' } as const;
export type StatsWindow = keyof typeof WINDOWS;

export function isStatsWindow(value: unknown): value is StatsWindow {
  return typeof value === 'string' && Object.hasOwn(WINDOWS, value);
}

export function useGoalTypeStats(window: StatsWindow) {
  return useQuery({
    queryKey: ['goal-type-stats', window],
    queryFn: async () => json(await api.stats['goal-types'].$get({ query: { window } })),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
}
