import type { GoalTypeDef } from '../../contract/goal-type.js';

export function arbiterTypes(): GoalTypeDef[] {
  return [
    {
      name: 'judge-split',
      kind: 'judge',
      family: 'arbiter',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [],
      judgeType: null,
      grants: [],
    },

    {
      name: 'judge-integration',
      kind: 'judge',
      family: 'arbiter',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [],
      judgeType: null,
      grants: [],
    },

    /**
     * `judge-contradiction` — whether two memories can both be followed. Called
     * only on pairs the deterministic screen suspects, when a memory is written
     * (ADR-060). It says whether they conflict; policy says which one stands.
     */
    {
      name: 'judge-contradiction',
      kind: 'judge',
      family: 'arbiter',
      leafOnly: true,
      tier: { default: 'mid', ladder: ['mid', 'high'] },
      deterministic: [],
      judgeType: null,
      grants: [],
    },
  ];
}
