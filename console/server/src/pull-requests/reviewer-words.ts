/**
 * What reviewers wrote on a pull request, and which of it asks the factory for
 * something (ADR-066): comments on lines and the bodies of reviews, unless they
 * approve or are resolved, and in the conversation only what is addressed to it.
 */

import { isFactoryComment, type Direction, type Feedback } from '../factory.js';
import type { RepoReads } from './repo-reads.js';
import { bodyOf, readResolved, rootOf, saidBefore, type LineComment, type Written } from './review-threads.js';
import type { Author, Writers } from './writers.js';

export interface Words {
  feedback: Feedback[];
  directions: Direction[];
  /** The last thing any of them wrote, whether or not it asks for anything. */
  lastWord: string | null;
  /** What the App itself wrote in the conversation. */
  own: string[];
}

interface RawReview extends Written {
  state: string;
  submitted_at?: string;
}
interface Comment extends Written {
  created_at: string;
}
type By<T> = T & { user: Author };

/** A review in one of these states asks for nothing: it approves, or was set aside. */
const ASKS_NOTHING: ReadonlySet<string> = new Set(['APPROVED', 'DISMISSED']);
const ADDRESSED = /^\s*\/corellia(?![\w-])[ \t]*/i;
const DIRECTION = /^(stop|resume)[ \t.!]*(?:\n|$)/i;

/** How the factory's own comments are known. */
export interface Self {
  /** The login of the bot the App acts as. */
  bot: string;
  /** GitHub's ids of the comments the log says revisions posted. */
  replies: ReadonlySet<number>;
}

export async function readWords(reads: RepoReads, writers: Writers, number: number, { bot, replies }: Self): Promise<Words> {
  const list = async <T>(path: string): Promise<T[]> => (await reads.all<T>('pulls', path)) ?? [];
  const [lines, reviews, conversation] = await Promise.all([
    list<LineComment>(`/pulls/${number}/comments`),
    list<RawReview>(`/pulls/${number}/reviews`),
    list<Comment>(`/issues/${number}/comments`),
  ]);
  const heard = <T extends Written>(written: T[]): Promise<By<T>[]> => writers.heard(written.filter((w) => !replies.has(w.id) && !isFactoryComment(bodyOf(w))));
  const [heardLines, heardReviews, heardConversation] = await Promise.all([heard(lines), heard(reviews.filter((r) => r.submitted_at)), heard(conversation)]);

  const reviewOf = new Map(reviews.map((r) => [r.id, r]));
  const settled = heardLines.length === 0 ? new Set<number>() : await readResolved(reads, number);
  const open = heardLines.filter((c) => !settled.has(rootOf(c)) && !ASKS_NOTHING.has(reviewOf.get(c.pull_request_review_id ?? 0)?.state ?? ''));
  const thread = { lines, heard: new Set<LineComment>(heardLines), replies };
  const said = heardConversation.map((c) => ({ ...addressed(c), comment: c }));

  return {
    feedback: [
      ...open.map((c) => onLine(c, saidBefore(c, thread), reviewOf.get(c.pull_request_review_id ?? 0)?.submitted_at)),
      ...heardReviews.filter((r) => !ASKS_NOTHING.has(r.state)).map(ofReview),
      ...said.flatMap(({ comment, asks }) => (asks === null ? [] : [inConversation(comment, asks)])),
    ]
      .filter((f) => f.text.trim() !== '')
      .sort((a, b) => a.at - b.at),
    directions: said.flatMap(({ direction }) => direction ?? []).sort((a, b) => a.at - b.at),
    lastWord: lastOf([
      ...heardLines.map((c) => ({ at: Date.parse(c.created_at), text: bodyOf(c) })),
      ...heardReviews.map((r) => ({ at: Date.parse(r.submitted_at!), text: bodyOf(r) })),
      ...said.map(({ comment, direction, asks }) => ({ at: Date.parse(comment.created_at), text: direction === null ? bodyOf(comment) : (asks ?? '') })),
    ]),
    own: conversation.filter((c) => c.user?.login === bot).map(bodyOf),
  };
}

function onLine(comment: By<LineComment>, earlier: string, submittedAt: string | undefined): Feedback {
  const { id, user, path, created_at } = comment;
  const line = comment.line ?? comment.original_line ?? null;
  // A comment drafted in a review is seen by nobody until the review is submitted.
  const at = Math.max(Date.parse(created_at), Date.parse(submittedAt ?? created_at));
  return { id: `comment-${id}`, githubId: id, on: 'line', by: user.login, path, ...(line === null ? {} : { line }), at, text: earlier + bodyOf(comment) };
}

function ofReview(review: By<RawReview>): Feedback {
  return { id: `review-${review.id}`, githubId: review.id, on: 'review', by: review.user.login, at: Date.parse(review.submitted_at!), text: bodyOf(review) };
}

function inConversation({ id, user, created_at }: By<Comment>, text: string): Feedback {
  return { id: `conversation-${id}`, githubId: id, on: 'conversation', by: user.login, at: Date.parse(created_at), text };
}

/**
 * What a comment in the conversation says to the factory, when it starts with
 * `/corellia`: whether to stop or go on, on the first line, and what it asks besides.
 */
function addressed(comment: By<Comment>): { direction: Direction | null; asks: string | null } {
  const body = bodyOf(comment);
  const start = ADDRESSED.exec(body);
  if (start === null) return { direction: null, asks: null };
  const said = body.slice(start[0].length);
  const told = DIRECTION.exec(said);
  if (told === null) return { direction: null, asks: said };
  const action = told[1]!.toLowerCase() as Direction['action'];
  return { direction: { githubId: comment.id, action, by: comment.user.login, at: Date.parse(comment.created_at) }, asks: said.slice(told[0].length) };
}

function lastOf(words: { at: number; text: string }[]): string | null {
  const said = words.filter((w) => w.text.trim() !== '').sort((a, b) => a.at - b.at);
  return said.at(-1)?.text.trim() ?? null;
}
