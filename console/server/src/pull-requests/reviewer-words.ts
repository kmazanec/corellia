/**
 * What reviewers wrote on an open pull request, and which of it asks the factory
 * for something (ADR-066): comments on lines and the bodies of reviews, unless they
 * approve or are resolved, and in the conversation only what is addressed to it.
 * Telling it to stop or to go on counts wherever it is written.
 *
 * Anybody may write on a public pull request, and as much as they like. So each
 * page is cut down as it arrives to what could matter, whoever wrote it, and then
 * to what people who are heard wrote.
 */

import { isFactoryComment, type Direction, type Feedback } from '../factory.js';
import { spokenIn, type Spoken } from './addressed.js';
import type { RepoReads } from './repo-reads.js';
import { bodyOf, readResolved, rootOf, saidBefore, type LineComment, type Written } from './review-threads.js';
import type { Author, Writers } from './writers.js';

export interface Words {
  feedback: Feedback[];
  directions: Direction[];
  /** What the App itself wrote in the conversation. */
  own: string[];
}

export interface Review extends Written {
  state: string;
  submitted_at?: string;
}
export interface Comment extends Written {
  created_at: string;
  updated_at?: string;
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

/** Whether the factory wrote it, by the log's word or by the marker. */
export const isOwn = (written: Written, { replies }: Self): boolean => replies.has(written.id) || isFactoryComment(bodyOf(written));

/** `has` says where GitHub counts anything at all, which saves asking for what is not there. */
export async function readWords(reads: RepoReads, writers: Writers, number: number, self: Self, has: { lines: boolean; conversation: boolean }): Promise<Words> {
  const reviews = await readReviews(reads, writers, number, self);
  const lines = has.lines ? await readLines(reads, writers, number, self, reviews.known) : [];
  const { said: conversation, own } = has.conversation ? await readConversation(reads, writers, number, self) : { said: [], own: [] };
  const said = [...lines, ...reviews.said, ...conversation].sort((a, b) => a.at - b.at);
  return {
    feedback: said.flatMap(({ asks }) => asks ?? []),
    directions: said
      .flatMap(({ githubId, action, by, at, changedAt }) => (action === null ? [] : [{ githubId, action, by, at: action === 'stop' ? changedAt : at }]))
      .sort((a, b) => a.at - b.at),
    own,
  };
}

/** One thing a reviewer wrote, wherever that was. */
interface Said extends Spoken {
  githubId: number;
  by: string;
  at: number;
  /** When it was last edited, where GitHub says: somebody can turn a comment into a stop. */
  changedAt: number;
  /** What it asks of the factory; null when it asks for nothing. */
  asks: Feedback | null;
}

/** What a line comment needs of the review it was written in. */
type KnownReviews = ReadonlyMap<number, Pick<Review, 'state' | 'submitted_at'>>;

async function readReviews(reads: RepoReads, writers: Writers, number: number, self: Self): Promise<{ said: Said[]; known: KnownReviews }> {
  const known = new Map<number, Pick<Review, 'state' | 'submitted_at'>>();
  const said: Said[] = [];
  await reads.each<Review>('pulls', `/pulls/${number}/reviews`, null, async (page) => {
    for (const { id, state, submitted_at } of page) known.set(id, { state, ...(submitted_at === undefined ? {} : { submitted_at }) });
    const couldMatter = page.filter((r) => r.submitted_at !== undefined && !isOwn(r, self) && saysSomething(spokenIn(bodyOf(r)), !ASKS_NOTHING.has(r.state)));
    said.push(...(await writers.heard(couldMatter)).map(asReview));
  });
  return { said, known };
}

async function readLines(reads: RepoReads, writers: Writers, number: number, self: Self, reviews: KnownReviews): Promise<Said[]> {
  const resolved = await readResolved(reads, number);
  const stateOf = (c: LineComment) => reviews.get(c.pull_request_review_id ?? 0)?.state ?? '';
  const isAsking = (c: LineComment) => !resolved.has(rootOf(c)) && !ASKS_NOTHING.has(stateOf(c));
  const heard: By<LineComment>[] = [];
  const quotable: LineComment[] = [];
  await reads.each<LineComment>('pulls', `/pulls/${number}/comments`, null, async (page) => {
    // In a thread that is open, what asks for nothing may still be quoted before what does.
    const couldMatter = page.filter((c) => !isOwn(c, self) && saysSomething(spokenIn(bodyOf(c)), !resolved.has(rootOf(c))));
    const heardHere = await writers.heard(couldMatter);
    heard.push(...heardHere);
    quotable.push(...page.filter((c) => self.replies.has(c.id)), ...heardHere);
  });
  quotable.sort((a, b) => a.id - b.id);
  return heard.map((c) => onLine(c, reviews.get(c.pull_request_review_id ?? 0)?.submitted_at, saidBefore(c, quotable, self.replies), isAsking(c)));
}

/** People talk to each other here, so only what is addressed to the factory asks it for anything. */
async function readConversation(reads: RepoReads, writers: Writers, number: number, self: Self): Promise<{ said: Said[]; own: string[] }> {
  const said: Said[] = [];
  const own: string[] = [];
  await reads.each<Comment>('pulls', `/issues/${number}/comments`, null, async (page) => {
    own.push(...page.filter((c) => c.user?.login === self.bot).map(bodyOf));
    const addressed = page.filter((c) => !isOwn(c, self) && spokenIn(bodyOf(c)).isAddressed);
    said.push(...(await writers.heard(addressed)).map(inConversation));
  });
  return { said, own };
}

const saysSomething = ({ action, text }: Spoken, isAsking: boolean): boolean => action !== null || (isAsking && text !== '');

function onLine(comment: By<LineComment>, submittedAt: string | undefined, earlier: string, isAsking: boolean): Said {
  const { id: githubId, user, path, created_at, updated_at, in_reply_to_id: threadOf } = comment;
  const line = comment.line ?? comment.original_line ?? null;
  // A comment drafted in a review is seen by nobody until the review is submitted.
  const at = Math.max(Date.parse(created_at), Date.parse(submittedAt ?? created_at));
  const words = { ...spokenIn(bodyOf(comment)), githubId, by: user.login, at, changedAt: Math.max(at, Date.parse(updated_at ?? created_at)) };
  const place = { ...(threadOf === undefined ? {} : { threadOf }), path, ...(line === null ? {} : { line }) };
  const asks = isAsking && words.text !== '';
  return { ...words, asks: asks ? { id: `comment-${githubId}`, githubId, on: 'line', by: words.by, ...place, at, text: earlier + words.text } : null };
}

/** GitHub does not say when the body of a review was edited. */
function asReview(review: By<Review>): Said {
  const { id: githubId, user, state } = review;
  const at = Date.parse(review.submitted_at!);
  const words = { ...spokenIn(bodyOf(review)), githubId, by: user.login, at, changedAt: at };
  const asks = words.text !== '' && !ASKS_NOTHING.has(state);
  return { ...words, asks: asks ? { id: `review-${githubId}`, githubId, on: 'review', by: words.by, at, text: words.text } : null };
}

function inConversation(comment: By<Comment>): Said {
  const { id: githubId, user, created_at, updated_at } = comment;
  const at = Date.parse(created_at);
  const words = { ...spokenIn(bodyOf(comment)), githubId, by: user.login, at, changedAt: Math.max(at, Date.parse(updated_at ?? created_at)) };
  return { ...words, asks: words.text === '' ? null : { id: `conversation-${githubId}`, githubId, on: 'conversation', by: words.by, at, text: words.text } };
}
