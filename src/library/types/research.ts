import type { GoalTypeDef } from '../../contract/goal-type.js';
import { artifactPresent } from '../checks.js';
import { FACT_DRAFT_SCHEMA, factCitationVerified, GROUND_FACT_SPEC_SCHEMA, groundFactInput } from '../fact-citation.js';
import { findingsSourceCheck } from '../pm-checks.js';
import { FINDINGS_SCHEMA } from '../pm-schemas.js';

export function researchTypes(): GoalTypeDef[] {
  return [
    /**
     * `research-external` — answer a question from external sources and emit
     * a cited findings artifact. Every claim carries a source; load-bearing
     * claims are corroborated by at least two independent sources. Key claims
     * are tagged for optional adversarial spot-check (judge delegation, not
     * per-claim fan-out). Facts are marked provisional and never written to
     * memory directly — the spawner promotes them.
     *
     * Tier: mid → high.
     * Grants: web search/fetch. Nothing that reads the repo: what the question
     * needs from it is in the spec, and a page must not be able to ask for more.
     * No fs.write — findings are provisional artifacts, not durable state.
     * Per ADR-023: outputSchema drives structured emission.
     */
    {
      name: 'research-external',
      kind: 'learn',
      family: 'research',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [artifactPresent, findingsSourceCheck],
      judgeType: null,
      grants: ['web.search', 'web.fetch'],
      outputSchema: FINDINGS_SCHEMA,
    },

    /**
     * `ground-fact` — look up one external value and emit it with the passage
     * that states it (ADR-058). The gate re-reads the passage on the page the
     * factory fetched, so a citation cannot be invented; the judge reads whether
     * the passage answers the question that was asked. A passing fact goes on
     * record for the project.
     *
     * Tier: mid → high.
     * Grants: web search/fetch, for the same reasons as above.
     */
    {
      name: 'ground-fact',
      kind: 'learn',
      family: 'research',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [factCitationVerified],
      judgeType: 'critique-doc',
      grants: ['web.search', 'web.fetch'],
      outputSchema: FACT_DRAFT_SCHEMA,
      inputSchema: GROUND_FACT_SPEC_SCHEMA,
      validateInput: groundFactInput,
    },
  ];
}
