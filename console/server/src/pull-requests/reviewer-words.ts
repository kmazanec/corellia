/**
 * What reviewers wrote on a pull request, and which of it asks the factory for
 * something (ADR-066): comments on lines and the bodies of reviews, unless they
 * approve or are resolved, and in the conversation only what is addressed to it.
 * Telling it to stop or to go on counts wherever it is written.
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

interface Review extends Written {
  state: string;
  submitted_at?: string;
}
interface Comment extends Written {
  created_at: string;
}
type By<T> = T & { user: Author };

/** A review in one of these states asks for nothing: it approves, or was set aside. */
const ASKS_NOTHING: ReadonlySet<string> = new Set(['APPROVED', 'DISMISSED']);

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
    list<Review>(`/pulls/${number}/reviews`),
    list<Comment>(`/issues/${number}/comments`),
  ]);
  const heard = <T extends Written>(written: T[]): Promise<By<T>[]> => writers.heard(written.filter((w) => !replies.has(w.id) && !isFactoryComment(bodyOf(w))));
  const [heardLines, heardReviews, heardConversation] = await Promise.all([heard(lines), heard(reviews.filter((r) => r.submitted_at)), heard(conversation)]);

  const settled = heardLines.length === 0 ? new Set<number>() : await readResolved(reads, number);
  const thread = { lines, heard: new Set<LineComment>(heardLines), replies };
  const reviewOf = new Map(reviews.map((r) => [r.id, r]));
  const said = [
    ...heardLines.map((c) => {
      const review = reviewOf.get(c.pull_request_review_id ?? 0);
      return onLine(c, review, saidBefore(c, thread), !settled.has(rootOf(c)));
    }),
    ...heardReviews.map(asReview),
    ...heardConversation.map(inConversation),
  ].sort((a, b) => a.at - b.at);

  return {
    feedback: said.flatMap(({ asks }) => asks ?? []),
    directions: said.flatMap(({ githubId, action, by, at }) => (action === null ? [] : [{ githubId, action, by, at }])),
    lastWord: said.filter(({ text }) => text !== '').at(-1)?.text ?? null,
    own: conversation.filter((c) => c.user?.login === bot).map(bodyOf),
  };
}

/** One thing a reviewer wrote, wherever that was. */
interface Said extends ReturnType<typeof takeApart> {
  githubId: number;
  by: string;
  at: number;
  /** What it asks of the factory; null when it asks for nothing. */
  asks: Feedback | null;
}

function onLine(comment: By<LineComment>, review: Review | undefined, earlier: string, isOpen: boolean): Said {
  const { id: githubId, user, path, created_at } = comment;
  const line = comment.line ?? comment.original_line ?? null;
  // A comment drafted in a review is seen by nobody until the review is submitted.
  const at = Math.max(Date.parse(created_at), Date.parse(review?.submitted_at ?? created_at));
  const words = { ...takeApart(bodyOf(comment)), githubId, by: user.login, at };
  const isAsking = isOpen && words.text !== '' && !ASKS_NOTHING.has(review?.state ?? '');
  const place = { path, ...(line === null ? {} : { line }) };
  return { ...words, asks: isAsking ? { id: `comment-${githubId}`, githubId, on: 'line', by: words.by, ...place, at, text: earlier + words.text } : null };
}

function asReview(review: By<Review>): Said {
  const { id: githubId, user, state } = review;
  const words = { ...takeApart(bodyOf(review)), githubId, by: user.login, at: Date.parse(review.submitted_at!) };
  const isAsking = words.text !== '' && !ASKS_NOTHING.has(state);
  return { ...words, asks: isAsking ? { id: `review-${githubId}`, githubId, on: 'review', by: words.by, at: words.at, text: words.text } : null };
}

/** People talk to each other here, so only what is addressed to the factory asks it for anything. */
function inConversation(comment: By<Comment>): Said {
  const { id: githubId, user, created_at } = comment;
  const words = { ...takeApart(bodyOf(comment)), githubId, by: user.login, at: Date.parse(created_at) };
  const isAsking = words.text !== '' && words.isAddressed;
  return { ...words, asks: isAsking ? { id: `conversation-${githubId}`, githubId, on: 'conversation', by: words.by, at: words.at, text: words.text } : null };
}

const ADDRESS = /^\s*\/corellia(?![\w-])[ \t]*/i;
const DIRECTION = /^(stop|resume)[ \t.!]*(?:\n|$)/i;

/** Something written, as what it says to the factory: `/corellia` at its start addresses it, `stop` or `resume` alone on that line directs it, and `text` is the rest. */
function takeApart(body: string): { isAddressed: boolean; action: Direction['action'] | null; text: string } {
  const address = ADDRESS.exec(body);
  if (address === null) return { isAddressed: false, action: null, text: withoutBlankEnds(body) };
  const said = body.slice(address[0].length);
  const direction = DIRECTION.exec(said);
  const action = (direction?.[1]?.toLowerCase() ?? null) as Direction['action'] | null;
  return { isAddressed: true, action, text: withoutBlankEnds(said.slice(direction?.[0].length ?? 0)) };
}

const withoutBlankEnds = (text: string): string => text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
