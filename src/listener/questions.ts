/**
 * What a commission has asked a person, and what it was told. All of it is read
 * back from the event log, so an answer counts wherever the commission resumes:
 * in the process that asked, after a restart, or on another worker.
 */

import type { CommissionInput } from '../contract/brief.js';
import type { Authority, DecisionBrief } from '../contract/decision.js';
import type { EventStore, ParkHolder } from '../contract/events.js';
import type { Goal, MemoryPointer } from '../contract/goal.js';
import { isInScope } from '../library/checks.js';

export interface AnsweredQuestion {
  brief: DecisionBrief;
  answer: string;
}

export interface CommissionQuestions {
  /** The question the commission is parked on, and when its time runs out. */
  open: { brief: DecisionBrief; deadline: number } | null;
  /** The questions answered so far, oldest first. */
  answered: AnsweredQuestion[];
}

/**
 * The questions of `intentId`'s current commission. Commissioning the same id
 * again starts over: a fresh run inherits no answer, and no grant.
 */
export async function questionsOf(store: EventStore, intentId: string): Promise<CommissionQuestions> {
  let open: CommissionQuestions['open'] = null;
  let answered: AnsweredQuestion[] = [];
  let resuming = false;
  for (const event of await store.list({ goalId: intentId })) {
    switch (event.type) {
      case 'parked':
        open = { brief: event.brief, deadline: event.at + event.ttlMs };
        break;
      case 'resumed':
        if (open !== null) answered.push({ brief: open.brief, answer: event.answer });
        open = null;
        resuming = true;
        break;
      case 'blocked':
        if (event.resolution !== 'park') open = null;
        // A refusal ends the commission, so the next one starts over.
        resuming = false;
        break;
      case 'goal-received':
        if (!resuming) answered = [];
        open = null;
        resuming = false;
        break;
      default:
        break;
    }
  }
  return { open, answered };
}

/** What a park left in the log amounts to: enough to answer it, or to end it at its deadline. */
export interface OpenPark {
  input: CommissionInput;
  brief: DecisionBrief;
  deadline: number;
}

/** Every commission `holder` left parked on a question nobody has answered or closed. */
export async function openParks(store: EventStore, holder: ParkHolder): Promise<OpenPark[]> {
  const heldBy = new Map<string, ParkHolder | undefined>();
  for (const event of await store.list({ type: 'parked' })) {
    if (event.type === 'parked') heldBy.set(event.goalId, event.heldBy);
  }
  const parks: OpenPark[] = [];
  for (const [intentId, lastHolder] of heldBy) {
    if (lastHolder !== holder) continue;
    const root = await rootGoalOf(store, intentId);
    const { open } = await questionsOf(store, intentId);
    if (root !== null && open !== null) parks.push({ input: commissionFrom(root), ...open });
  }
  return parks;
}

async function rootGoalOf(store: EventStore, goalId: string): Promise<Goal | null> {
  const received = (await store.list({ goalId, type: 'goal-received' })).at(-1);
  return received?.type === 'goal-received' && received.goal.parentId === null ? received.goal : null;
}

/** The root types a commission has to name. Any other root is the `deliver-intent` that naming none gives. */
const NAMED_ROOTS: readonly NonNullable<CommissionInput['rootType']>[] = ['improve-factory', 'map-repo', 'revise-pr'];

/** The commission that minted `root`. What a root goal carries is what its tree runs on. */
function commissionFrom(root: Goal): CommissionInput {
  const { type, parentId: _parentId, memories: _memories, maxRounds: _maxRounds, ...input } = root;
  const rootType = NAMED_ROOTS.find((named) => named === type);
  return { ...input, ...(rootType === undefined ? {} : { rootType }) };
}

/** Each answer as the resumed tree reads it, the latest under the commission's own `:answer` id. */
export function answerPointers(intentId: string, answers: { question: string; answer: string }[]): MemoryPointer[] {
  return answers.map(({ question, answer }, index) => ({
    id: index === answers.length - 1 ? `${intentId}:answer` : `${intentId}:answer-${index + 1}`,
    layer: 'project',
    content: `Question: ${question}\nAnswer: ${answer}`,
    provenance: 'trusted',
  }));
}

/** Everything a person has granted the commission in `answered`. */
export function grantsIn(answered: AnsweredQuestion[]): Authority[] {
  return answered.flatMap(({ brief, answer }) =>
    brief.authority !== undefined && isGrant(answer) ? [brief.authority] : [],
  );
}

/** Whether `grants` together allow all of `wanted`. A granted path covers everything under it. */
export function covers(grants: Authority[], wanted: Authority): boolean {
  const paths = grants.flatMap((grant) => grant.paths);
  const goalTypes = grants.flatMap((grant) => grant.goalTypes);
  return (
    wanted.paths.length + wanted.goalTypes.length > 0 &&
    wanted.paths.every((path) => paths.length > 0 && isInScope(path, paths)) &&
    wanted.goalTypes.every((type) => goalTypes.includes(type))
  );
}

/**
 * Whether `answer` ends the commission rather than letting it go on: a plain
 * `deny`, or anything but a grant where authority was asked for.
 */
export function refuses(brief: DecisionBrief, answer: string): boolean {
  return brief.authority !== undefined ? !isGrant(answer) : answer.trim().toLowerCase() === 'deny';
}

/** What becomes of a question nobody answers: its safe answer is no, or else it goes back to whoever commissioned it. */
export function unanswered(brief: DecisionBrief): 'deny' | 'bounce' {
  return brief.onTimeout === 'deny' ? 'deny' : 'bounce';
}

/**
 * Close the question an intent is parked on, now that nobody answered it in time:
 * its own timeout value applies, and goes on record. The log says which question
 * that is, so whoever holds the park may call this. Null when the log shows no
 * open question, because someone else has answered or closed it.
 */
export async function closeUnanswered(store: EventStore, intentId: string, at: number): Promise<'deny' | 'bounce' | null> {
  const { open } = await questionsOf(store, intentId);
  if (open === null) return null;
  const resolution = unanswered(open.brief);
  await recordClosed(store, intentId, { brief: open.brief, resolution, at });
  return resolution;
}

/** Put on record that a question closed without letting its commission go on. A gate that asked it stays shut. */
export async function recordClosed(
  store: EventStore,
  intentId: string,
  closed: { brief: DecisionBrief; resolution: 'deny' | 'bounce'; at: number },
): Promise<void> {
  const { brief, resolution, at } = closed;
  if (brief.authority !== undefined) {
    await store.append({ type: 'gate-decision', at, goalId: brief.links[0] ?? intentId, resolution: 'denied' });
  }
  await store.append({ type: 'blocked', at, goalId: intentId, brief, resolution });
}

/** `grant`, alone or with a note set off from it: "grant, but only the token parser". */
function isGrant(answer: string): boolean {
  return /^grant(ed)?\s*($|[.,:;!—-])/i.test(answer.trim());
}
