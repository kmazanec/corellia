import type { ToolBroker, ToolDef } from '../contract/tool.js';
import { GRANT_TOOL_MAP } from '../contract/tool.js';

export const NOTE_TOOL_DEF: ToolDef = {
  name: 'note',
  description:
    'Record a short note in your durable working memory (your scratchpad). Use it to ' +
    'distill what a file you read MEANS for the task (e.g. "collectTree is called at ' +
    'engine.ts ~563 in the success branch") so the raw file can be dropped from context ' +
    'without losing the insight. Notes persist across steps; raw reads may be evicted.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string', description: 'The note to remember.' } },
    required: ['text'],
  },
};

/**
 * Whether a goal type's grants include at least one grant that maps to a known
 * tool in GRANT_TOOL_MAP. This predicate selects the step-loop path.
 */
export function isToolGranted(grants: string[]): boolean {
  const allGranted = Object.values(GRANT_TOOL_MAP).flat();
  return grants.some((grant) => allGranted.includes(grant as never));
}

/**
 * Derive the ToolDef array the brain receives for a step, from the intersection
 * of the type's grants and GRANT_TOOL_MAP. The broker remains the executor.
 *
 * A broker that lists its tools offers only those: a granted tool it does not
 * carry (one whose provider is not configured, say) would refuse every call, so
 * the brain never sees it.
 */
export function deriveToolDefs(
  grants: string[],
  broker?: Pick<ToolBroker, 'defs'>,
): ToolDef[] {
  const brokerDefMap = broker?.defs !== undefined
    ? new Map(broker.defs().map((def) => [def.name, def] as const))
    : undefined;

  const defs: ToolDef[] = [];
  for (const [toolName, toolGrants] of Object.entries(GRANT_TOOL_MAP)) {
    if (!toolGrants.some((grant) => grants.includes(grant))) {
      continue;
    }
    const def = brokerDefMap === undefined ? fallbackToolDef(toolName) : brokerDefMap.get(toolName);
    if (def !== undefined) defs.push(def);
  }
  return defs;
}

function fallbackToolDef(name: string): ToolDef {
  return {
    name,
    description: `Tool: ${name}`,
    parameters: { type: 'object', properties: {}, additionalProperties: true },
  };
}
