/**
 * The proposal queue over HTTP (ADR-055). People see the proposals of repos they
 * can read, and need write access to decide one: accepting spends the same
 * budget as commissioning.
 */

import { createRoute, z } from '@hono/zod-openapi';
import type { Context } from 'hono';

import type { Proposal, ProposalRecord } from '../factory.js';
import type { Decider, DecisionResult, PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import type { ReadModel } from '../read-model/read-model.js';
import type { ApiEnv } from './auth.js';
import { requireDecidableProposal, requireVisibleProposal, seesSpend, viewFor } from './authorization.js';
import { AcceptProposalRequest, ErrorBody, JobView, ProposalId, ProposalState, ProposalView, refusals, RejectProposalRequest } from './schemas.js';
import { apiRouter, wire } from './wire.js';

/** The operator token has no login. The colon keeps this from being anybody's. */
const OPERATOR_ACTOR = 'corellia:operator';
const PAGE = 200;

const json = <S extends z.ZodType>(schema: S, description: string) => ({ content: { 'application/json': { schema } }, description });
const params = z.object({ proposalId: ProposalId });
const oneProposal = z.object({ proposal: ProposalView });
const conflict = json(ErrorBody, 'Already decided, changed since it was read, or its repo takes no work now');

const list = createRoute({
  method: 'get',
  path: '/proposals',
  tags: ['proposals'],
  summary: 'Work the factory would like to do, newest first',
  request: { query: z.object({ state: ProposalState.optional() }) },
  responses: { 200: json(z.object({ proposals: z.array(ProposalView) }), `At most ${PAGE} of the proposals the caller may see`), ...refusals },
});

const read = createRoute({
  method: 'get',
  path: '/proposals/{proposalId}',
  tags: ['proposals'],
  summary: 'One proposal, with the commission it would run',
  request: { params },
  responses: { 200: json(oneProposal, 'The proposal'), ...refusals },
});

const accept = createRoute({
  method: 'post',
  path: '/proposals/{proposalId}/accept',
  tags: ['proposals'],
  summary: 'Queue the proposed job, with changes if any',
  request: { params, body: { content: { 'application/json': { schema: AcceptProposalRequest } }, required: true } },
  responses: {
    200: json(z.object({ proposal: ProposalView, job: JobView }), 'Accepted; the job is queued'),
    ...refusals,
    409: conflict,
    422: json(ErrorBody, 'This proposal cannot be changed that way'),
  },
});

const reject = createRoute({
  method: 'post',
  path: '/proposals/{proposalId}/reject',
  tags: ['proposals'],
  summary: 'Turn the proposal down; the same evidence does not ask again for a while',
  request: { params, body: { content: { 'application/json': { schema: RejectProposalRequest } }, required: true } },
  responses: { 200: json(oneProposal, 'Rejected'), ...refusals, 409: conflict },
});

export function proposalsRoutes(model: ReadModel, proposals: PgProposalQueue | undefined) {
  const noQueue = { error: 'proposals need the shared Postgres (DATABASE_URL)' };

  return apiRouter()
    .openapi(list, async (c) => {
      const view = await viewFor(c);
      if (!proposals) return c.json(noQueue, 503);
      const { state } = c.req.valid('query');
      const visible = view.factoryAdmin ? {} : { places: view.grants };
      const shown = await proposals.list({ ...visible, ...(state === undefined ? {} : { state }), newest: PAGE });
      return c.json({ proposals: shown.reverse().map(proposalView) }, 200);
    })
    .openapi(read, async (c) => {
      if (!proposals) return c.json(noQueue, 503);
      const record = await requireVisibleProposal(c, proposals, c.req.valid('param').proposalId);
      return c.json({ proposal: proposalView(record) }, 200);
    })
    .openapi(accept, async (c) => {
      if (!proposals) return c.json(noQueue, 503);
      const { proposal } = await requireDecidableProposal(c, proposals, c.req.valid('param').proposalId);
      const { revision, edits } = c.req.valid('json');
      const result = await proposals.accept(proposal.id, await decider(c, proposal, revision), edits);
      if (!result.ok) return c.json({ error: result.message }, statusOf(result));
      await model.sync();
      return c.json({ proposal: proposalView(result.record), job: wire(JobView, model.job(proposal.commission.id)) }, 200);
    })
    .openapi(reject, async (c) => {
      if (!proposals) return c.json(noQueue, 503);
      const { proposal } = await requireDecidableProposal(c, proposals, c.req.valid('param').proposalId);
      const { revision, reason } = c.req.valid('json');
      const result = await proposals.reject(proposal.id, await decider(c, proposal, revision), reason);
      if (!result.ok) return c.json({ error: result.message }, result.error === 'not-found' ? 404 : 409);
      return c.json({ proposal: proposalView(result.record) }, 200);
    });
}

async function decider(c: Context<ApiEnv>, { orgId }: Proposal, revision: number): Promise<Decider> {
  const user = c.get('caller').user ?? undefined;
  return { by: user?.login ?? OPERATOR_ACTOR, user, seesSpend: orgId === undefined || (await seesSpend(c, orgId)), revision };
}

const statusOf = ({ error }: Extract<DecisionResult, { ok: false }>) => ({ 'not-found': 404, conflict: 409, invalid: 422 } as const)[error];

function proposalView({ proposal, ...record }: ProposalRecord): z.infer<typeof ProposalView> {
  const { id, source, title, rationale, repo, orgId, jobKind, evidence, commission } = proposal;
  return wire(ProposalView, {
    id,
    source,
    title,
    rationale,
    repo,
    orgId: orgId ?? null,
    kind: jobKind ?? 'product',
    evidence,
    commission,
    state: record.state,
    revision: record.revision,
    heldBecause: record.heldBecause,
    filedAt: record.filedAt,
    updatedAt: record.updatedAt,
    decision: record.decision,
  });
}
