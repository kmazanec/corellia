/**
 * A declared fact with no usable record becomes a `ground-fact` child, ahead of
 * every sibling that declared it. The decomposer only has to say which values a
 * child relies on; whether they still have to be looked up is worked out here.
 */

import type { ChildPlan } from '../../contract/decision.js';
import type { DeclaredFact } from '../../contract/external-needs.js';
import { declaredFacts } from '../../library/external-needs.js';
import { renormalizeShares } from '../split-validation.js';

export const GROUND_FACT = 'ground-fact';

const GROUNDING_SHARE = 0.1;

/**
 * Add a `ground-fact` child for each fact that some child, or `treeFacts`,
 * declares and `isUsable` rejects. A lookup the decomposer planned itself is
 * used instead of a second one. A failed lookup blocks only the children that
 * declared the fact.
 */
export async function withGroundingChildren(params: {
  children: ChildPlan[];
  /** Facts declared for the whole tree rather than by one child. */
  treeFacts: readonly DeclaredFact[];
  isUsable: (id: string) => Promise<boolean>;
}): Promise<ChildPlan[]> {
  const { children } = params;
  const declared = [...params.treeFacts, ...children.flatMap((child) => declaredFacts(child.spec))];
  const pending = new Map<string, DeclaredFact>();
  for (const fact of declared) {
    if (!pending.has(fact.id) && !(await params.isUsable(fact.id))) pending.set(fact.id, fact);
  }
  if (pending.size === 0) return children;

  const lookupFor = new Map<string, string>();
  for (const child of children) {
    const id = groundedBy(child);
    if (id !== null) lookupFor.set(id, child.localId);
  }
  const taken = new Set(children.map((child) => child.localId));
  const minted: ChildPlan[] = [];
  for (const fact of pending.values()) {
    if (lookupFor.has(fact.id)) continue;
    const lookup = groundingChild(fact, taken);
    taken.add(lookup.localId);
    lookupFor.set(fact.id, lookup.localId);
    minted.push(lookup);
  }
  return renormalizeShares([...minted, ...children.map((child) => awaitLookups(child, pending, lookupFor))]);
}

function groundingChild(fact: DeclaredFact, taken: ReadonlySet<string>): ChildPlan {
  let localId = `ground-${fact.id}`;
  for (let n = 2; taken.has(localId); n++) localId = `ground-${fact.id}-${n}`;
  return {
    localId,
    type: GROUND_FACT,
    title: `Look up ${fact.id}`,
    spec: { ...fact },
    scope: [],
    budgetShare: GROUNDING_SHARE,
    dependsOn: [],
  };
}

function awaitLookups(
  child: ChildPlan,
  pending: ReadonlyMap<string, DeclaredFact>,
  lookupFor: ReadonlyMap<string, string>,
): ChildPlan {
  // A lookup needs nothing from its siblings, so it can never close a cycle.
  if (groundedBy(child) !== null) return { ...child, dependsOn: [] };
  const lookups = declaredFacts(child.spec)
    .filter((fact) => pending.has(fact.id))
    .map((fact) => lookupFor.get(fact.id)!);
  return lookups.length === 0
    ? child
    : { ...child, dependsOn: [...new Set([...child.dependsOn, ...lookups])] };
}

/** The fact id a planned child looks up, or null when it is not a lookup. */
function groundedBy(child: ChildPlan): string | null {
  const id = (child.spec as { id?: unknown } | null)?.id;
  return child.type === GROUND_FACT && typeof id === 'string' ? id : null;
}
