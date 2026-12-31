import type { StepTranscript } from '../contract/brain.js';
import type { Budget, Goal } from '../contract/goal.js';
import type { GoalTypeDef } from '../contract/goal-type.js';
import type { RevisePrSpec } from '../contract/pull-request.js';
import type { ToolDef } from '../contract/tool.js';
import { newScratchpad, type Scratchpad } from './scratchpad.js';
import { stepLoopHardToolCallCap } from './step-loop-budget.js';
import { buildStepLoopInitialTranscript } from './step-loop-context.js';
import { isExploreThenEmitLeaf, type ReadOutputCache } from './step-loop-guards.js';
import { groundScope, type CheckVocabulary, type ScopeGrounding } from './leaf-grounding.js';
import { REPORT_MEMORY_TOOL_DEF } from './leaf-testimony.js';
import { NOTE_TOOL_DEF, deriveToolDefs } from './step-loop-tools.js';

export interface StepLoopCounters {
  remainingToolCalls: number;
  toolCallsMade: number;
  stepIndex: number;
  exploreReadCalls: number;
  readCalls: number;
  writeCalls: number;
  readWithoutWriteNudged: boolean;
  readWithoutEmitNudges: number;
  totalTokensUsed: number;
  toolBudgetWarned: boolean;
  forceEmitNext: boolean;
  malformRecoveryUsed: boolean;
}

export interface StepLoopSession {
  tools: ToolDef[];
  transcript: StepTranscript;
  scratchpad: Scratchpad;
  seenCalls: Set<string>;
  callKeyByCallId: Map<string, string>;
  readOutputCache: ReadOutputCache;
  isExploreThenEmit: boolean;
  grounding: ScopeGrounding;
  hardToolCallCap: number;
  counters: StepLoopCounters;
}

export function createStepLoopSession(params: {
  goal: Goal;
  grants: string[];
  budget: Budget;
  typeDef: GoalTypeDef;
  broker: { defs?: () => ToolDef[] };
  sandboxRepoRoot: string | undefined;
  priorTranscript: StepTranscript | undefined;
  priorRejectionReasons: string[] | undefined;
  checkVocabulary?: CheckVocabulary;
  revision?: RevisePrSpec;
  /** Whether the leaf is asked what it used and learned. */
  asksTestimony?: boolean;
}): StepLoopSession {
  const remainingToolCalls = params.budget.toolCalls;
  const isExploreThenEmit = isExploreThenEmitLeaf(params.typeDef);
  const grounding = groundScope(params.sandboxRepoRoot, params.goal.scope);

  return {
    tools: stepLoopTools(params.grants, params.broker, params.asksTestimony === true),
    transcript: buildStepLoopInitialTranscript({
      goal: params.goal,
      typeDef: params.typeDef,
      isExploreThenEmit,
      grounding,
      asksTestimony: params.asksTestimony === true,
      checkVocabulary: params.checkVocabulary,
      revision: params.revision,
      remainingToolCalls,
      sandboxRepoRoot: params.sandboxRepoRoot,
      priorTranscript: params.priorTranscript,
      priorRejectionReasons: params.priorRejectionReasons,
    }),
    scratchpad: newScratchpad(),
    seenCalls: new Set<string>(),
    callKeyByCallId: new Map<string, string>(),
    readOutputCache: new Map<string, string>(),
    isExploreThenEmit,
    grounding,
    hardToolCallCap: stepLoopHardToolCallCap(params.budget.toolCalls),
    counters: {
      remainingToolCalls,
      toolCallsMade: 0,
      stepIndex: 0,
      exploreReadCalls: 0,
      readCalls: 0,
      writeCalls: 0,
      readWithoutWriteNudged: false,
      readWithoutEmitNudges: 0,
      totalTokensUsed: 0,
      toolBudgetWarned: false,
      forceEmitNext: false,
      malformRecoveryUsed: false,
    },
  };
}

function stepLoopTools(
  grants: string[],
  broker: { defs?: () => ToolDef[] },
  asksTestimony: boolean,
): ToolDef[] {
  return [
    ...deriveToolDefs(grants, broker),
    NOTE_TOOL_DEF,
    ...(asksTestimony ? [REPORT_MEMORY_TOOL_DEF] : []),
  ];
}
