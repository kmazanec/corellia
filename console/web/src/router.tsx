import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';

import { isProposalState, type ProposalState } from './api/proposals';
import { isStatsWindow, type StatsWindow } from './api/stats';
import { ArtifactsView } from './views/ArtifactsView';
import { Dashboard } from './views/Dashboard';
import { FactoryView } from './views/FactoryView';
import { JobView } from './views/JobView';
import { OrgsView } from './views/OrgsView';
import { OrgView } from './views/OrgView';
import { ProposalsView } from './views/ProposalsView';
import { ProposalView } from './views/ProposalView';
import { PullRequestsView } from './views/PullRequestsView';
import { RepoView } from './views/RepoView';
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

const orgsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/orgs', component: OrgsView });

const orgRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/orgs/$orgId',
  component: function OrgRoute() {
    const { orgId } = orgRoute.useParams();
    return <OrgView key={orgId} orgId={orgId} />;
  },
});

const repoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/repos/$owner/$name',
  component: function RepoRoute() {
    const { owner, name } = repoRoute.useParams();
    return <RepoView slug={`${owner}/${name}`} />;
  },
});

const proposalsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/proposals',
  validateSearch: (search: Record<string, unknown>): { state?: ProposalState } => (isProposalState(search['state']) ? { state: search['state'] } : {}),
  component: function ProposalsRoute() {
    return <ProposalsView state={proposalsRoute.useSearch().state ?? 'open'} />;
  },
});

const proposalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/proposals/$proposalId',
  component: function ProposalRoute() {
    const { proposalId } = proposalRoute.useParams();
    return <ProposalView key={proposalId} proposalId={proposalId} />;
  },
});

const pullRequestsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/pull-requests', component: PullRequestsView });

const factoryRoute = createRoute({ getParentRoute: () => rootRoute, path: '/factory', component: FactoryView });

export const router = createRouter({
  routeTree: rootRoute.addChildren([dashboardRoute, jobRoute, artifactsRoute, statsRoute, orgsRoute, orgRoute, repoRoute, proposalsRoute, proposalRoute, pullRequestsRoute, factoryRoute]),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
