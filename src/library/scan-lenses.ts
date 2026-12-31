/**
 * The points of view a terraced scan sends its candidates out with.
 *
 * A scan asks for several answers to one question so the best can be kept, which
 * is only worth the cost when the answers differ. Each lens asks its candidate for
 * something the others are not asked for.
 */

const LENS_BRIEFS: Record<string, string> = {
  architect:
    'Cut along the boundaries. Find the few interfaces this work turns on, settle those first, ' +
    'and arrange the rest so that its parts can be built and changed without each other.',
  reuse:
    'Build on what is already there. Look for the module, convention or dependency that does part ' +
    'of this today, and propose the least new work that completes it.',
  contrarian:
    'Doubt the obvious answer. Name the assumption it rests on, then propose what you would do ' +
    'if that assumption is wrong.',
};

/** What a candidate with this lens is asked for. A lens without a brief of its own is asked for by name. */
export function lensBrief(lens: string): string {
  return LENS_BRIEFS[lens] ?? `Answer from the point of view named "${lens}", even where it leads away from the usual answer.`;
}
