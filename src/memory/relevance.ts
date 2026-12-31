/**
 * Whether a memory bears on a goal. This is the one matcher: every memory view
 * asks it, whatever store the log came from, so retrieval cannot differ by
 * substrate.
 *
 * The scorer is a parameter. The default compares terms, which is deterministic
 * and needs nothing outside the process; a scorer that compares meanings has the
 * same shape and can be passed in its place.
 */

import { sharedCount, subjectTerms } from './terms.js';

export interface RelevanceQuery {
  topic: string;
  scope: readonly string[];
}

/**
 * Score each content against the query. Zero means "not about this" and keeps
 * the memory out; any positive score lets it in, higher first.
 */
export type RelevanceScorer = (
  query: RelevanceQuery,
  contents: readonly string[],
) => readonly number[] | Promise<readonly number[]>;

/** The most memories one view returns for one goal; the rest would crowd the prompt. */
export const MAX_RETRIEVED = 6;

/** Two texts that share fewer subject terms than this are not about the same thing. */
const MIN_SHARED_TERMS = 2;
/** A long topic must also share this much of itself, or two common nouns would admit anything. */
const MIN_COVERAGE = 0.25;
/** What a memory citing a file inside the goal's scope is worth beside the terms it shares. */
const PATH_WEIGHT = 0.5;

export const lexicalRelevance: RelevanceScorer = (query, contents) => {
  const topicTerms = subjectTerms(query.topic);
  return contents.map((content) => scoreContent(topicTerms, query.scope, content));
};

/**
 * A memory is relevant when it shares at least two subject terms with the topic
 * and a quarter of the topic's terms, or covers every term of a one-term topic,
 * or shares one term and cites a path in the goal's scope.
 */
function scoreContent(topicTerms: ReadonlySet<string>, scope: readonly string[], content: string): number {
  const shared = sharedCount(topicTerms, subjectTerms(content));
  if (shared === 0) return 0;
  const coverage = shared / topicTerms.size;
  const citesScope = pathsIn(content).some((path) => scope.some((entry) => pathsMeet(path, entry)));
  const sharesSubject = shared === topicTerms.size || (shared >= MIN_SHARED_TERMS && coverage >= MIN_COVERAGE);
  if (!sharesSubject && !citesScope) return 0;
  return coverage + (citesScope ? PATH_WEIGHT : 0);
}

/** The repo-relative paths a text cites, without line numbers. */
function pathsIn(content: string): string[] {
  return (content.match(/(?<![\w.@-])[\w.@-]+(?:\/[\w.@-]+)+/g) ?? []).map(trimPath);
}

/** Whether one path is, or sits inside, the other. A top-level directory is too broad to count. */
function pathsMeet(cited: string, scopeEntry: string): boolean {
  const entry = trimPath(scopeEntry);
  if (!entry.includes('/')) return false;
  return cited === entry || cited.startsWith(`${entry}/`) || entry.startsWith(`${cited}/`);
}

function trimPath(path: string): string {
  return path.replace(/^\.\//, '').replace(/[/.]+$/, '');
}
