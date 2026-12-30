import type { GoalTypeDef } from '../../contract/goal-type.js';

export function improveTypes(): GoalTypeDef[] {
  return [
    /**
     * `propose-pattern` — abstract a recurrence cluster from the event log into
     * a provisional split memo. Reads the event log to locate goals that share a
     * structural shape with similar runtime splits, drafts a split-memo for that
     * shape, and writes it to the pattern store as `provisional` only. The engine
     * never self-trusts: promotion to `trusted` requires the human signoff — the
     * authority gap the machine cannot close on its own.
     *
     * Grants: event-log.read + pattern-store.write-provisional only. No product
     * repo access. No memory-store writes.
     *
     * Tier: high (weighing alternatives — which shape to abstract, how general
     * to make the memo). Escalates to human when the cluster is ambiguous or
     * when the proposed shape would subsume an existing trusted memo.
     *
     * Deep harness content (cluster-detection heuristics, generality threshold,
     * memo-format guidance) is iteration 6 work — the current harness section
     * carries the family skill plus the minimal type card.
     */
    {
      name: 'propose-pattern',
      kind: 'evolve',
      family: 'improve',
      leafOnly: true,
      tier: { default: 'high', ladder: ['high'] },
      deterministic: [],
      judgeType: null,
      grants: ['event-log.read', 'pattern-store.write-provisional'],
    },

    /**
     * `improve-factory` — turn a run's blockers that implicate the harness into
     * a factory-repo PR: prompts, skills, scripts, tests, or new type
     * definitions. Routed by generality: a lesson true of one project goes to a
     * `promote-memory` child instead.
     *
     * It only decomposes. An `implement` child writes the change and an
     * `open-pr` child ships it, so the change passes the same deterministic
     * checks and code review as any other. It decides from the blockers and the
     * log extract its commission carries, in one call with no tools.
     *
     * Grants: spawn only — no repo, memory, or merge capability of its own.
     *
     * Tier: high (bad harness output poisons every run beneath or after it).
     * Terminates at a factory-maintainer-reviewed PR — the human gate is the
     * proof of non-self-approval.
     */
    {
      name: 'improve-factory',
      kind: 'evolve',
      family: 'improve',
      leafOnly: false,
      // A second rung at the same tier gives the generality judgment ("a
      // repo-specific lesson, or a general harness gap?") another attempt
      // before the goal blocks (ADR-027).
      tier: { default: 'high', ladder: ['high', 'high'] },
      deterministic: [],
      judgeType: null,
      grants: ['spawn'],
      mustDecompose: true,
    },
  ];
}
