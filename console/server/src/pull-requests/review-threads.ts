/**
 * The threads of comments on a pull request's lines (ADR-066): what was already
 * said in one when a comment was added to it, and which of them people resolved.
 */

import { FACTORY_COMMENT_MARKER } from '../factory.js';
import type { RepoReads } from './repo-reads.js';
import type { Author } from './writers.js';

/** Anything somebody wrote on a pull request, as GitHub's REST API has it. */
export interface Written {
  id: number;
  user: Author | null;
  body?: string | null;
}
export interface LineComment extends Written {
  pull_request_review_id: number | null;
  /** The comment that started the thread; absent on that comment. */
  in_reply_to_id?: number;
  path: string;
  line?: number | null;
  original_line?: number | null;
  created_at: string;
}

/** How much of a thread goes with a comment in it, so that the comment itself is not lost behind it. */
const EARLIER_MESSAGES = 5;
const EARLIER_CHARS = 300;

export const rootOf = (comment: LineComment): number => comment.in_reply_to_id ?? comment.id;
export const bodyOf = ({ body }: Written): string => (body ?? '').replace(/\r\n?/g, '\n');

export interface Threads {
  /** Every comment on a line. */
  lines: readonly LineComment[];
  /** Those by people who are heard. */
  heard: ReadonlySet<LineComment>;
  /** The ids of those the factory posted. */
  replies: ReadonlySet<number>;
}

/** What people who are heard, and the factory, said before `comment` in its thread; empty when it is the first. Nobody else is quoted. */
export function saidBefore(comment: LineComment, { lines, heard, replies }: Threads): string {
  const earlier = lines
    .filter((c) => rootOf(c) === rootOf(comment) && c.id < comment.id && (heard.has(c) || replies.has(c.id)))
    .map((c) => `${replies.has(c.id) ? 'The factory' : c.user!.login}: ${shortened(c)}`);
  if (earlier.length === 0) return '';
  return `Earlier in this thread:\n${earlier.slice(-EARLIER_MESSAGES).join('\n')}\n\nThe comment:\n`;
}

function shortened(comment: LineComment): string {
  const body = bodyOf(comment).replaceAll(FACTORY_COMMENT_MARKER, '').trim();
  return body.length > EARLIER_CHARS ? `${body.slice(0, EARLIER_CHARS)}…` : body;
}

const RESOLVED = `query ($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved comments(first: 1) { nodes { fullDatabaseId } } }
      }
    }
  }
}`;

interface ThreadPage {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: { isResolved: boolean; comments: { nodes: { fullDatabaseId: string | number | null }[] } }[];
}

/**
 * The first comments of the threads people have resolved, which only GraphQL
 * says. A thread it cannot be asked about counts as open: answering a comment
 * that was settled costs less than leaving one that was not.
 */
export async function readResolved(reads: RepoReads, number: number): Promise<Set<number>> {
  const resolved = new Set<number>();
  let after: string | null = null;
  do {
    const page: ThreadPage | null = await threadPage(reads, number, after).catch(() => null);
    for (const { isResolved, comments } of page?.nodes ?? []) if (isResolved) resolved.add(Number(comments.nodes[0]?.fullDatabaseId));
    after = page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after !== null);
  return resolved;
}

async function threadPage(reads: RepoReads, number: number, after: string | null): Promise<ThreadPage | null> {
  const answer = await reads.query<{ repository: { pullRequest: { reviewThreads: ThreadPage } | null } | null }>(RESOLVED, { number, after });
  return answer?.repository?.pullRequest?.reviewThreads ?? null;
}
