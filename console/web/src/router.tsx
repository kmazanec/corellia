import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';

import { isStatsWindow, type StatsWindow } from './api/stats';
import { ArtifactsView } from './views/ArtifactsView';
import { Dashboard } from './views/Dashboard';
import { JobView } from './views/JobView';
import { Shell } from './views/Shell';
import { StatsView } from './views/StatsView';

const rootRoute = createRootRoute({ component: Shell });

const dashboardRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Dashboard });

const jobRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/jobs/$jobId',
  validateSearch: (search: Record<string, unknown>): { goal?: string } =>
    typeof search['goal'] === 'string' ? { goal: search['goal'] } : {},
  component: function JobRoute() {
    const { jobId } = jobRoute.useParams();
    const { goal } = jobRoute.useSearch();
    return <JobView key={jobId} jobId={jobId} goal={goal} />;
  },
});

const artifactsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/jobs/$jobId/artifacts',
  component: function ArtifactsRoute() {
    const { jobId } = artifactsRoute.useParams();
    return <ArtifactsView key={jobId} jobId={jobId} />;
  },
});

const statsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/stats',
  validateSearch: (search: Record<string, unknown>): { window?: StatsWindow } => (isStatsWindow(search['window']) ? { window: search['window'] } : {}),
  component: function StatsRoute() {
    return <StatsView window={statsRoute.useSearch().window ?? '30d'} />;
  },
});

export const router = createRouter({ routeTree: rootRoute.addChildren([dashboardRoute, jobRoute, artifactsRoute, statsRoute]) });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
