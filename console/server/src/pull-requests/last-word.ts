/**
 * The last thing a reviewer wrote on a pull request that has ended (ADR-066),
 * whether or not it asked for anything: whoever curates may find there why it was
 * merged or turned down.
 */

import { spokenIn } from './addressed.js';
import type { RepoReads } from './repo-reads.js';
import { bodyOf, type LineComment, type Written } from './review-threads.js';
import { isOwn, type Comment, type Review, type Self } from './reviewer-words.js';
import type { Author, Writers } from './writers.js';

interface Remark {
  user: Author;
  at: number;
  text: string;
}

/** Null when nobody who is heard wrote anything. */
export async function readLastWord(reads: RepoReads, writers: Writers, number: number, self: Self): Promise<string | null> {
  // Whoever had the last word, it was the last of theirs. So one from each author is all there is to keep.
  const last = new Map<number, Remark>();
  const take = <T extends Written>(path: string, writtenAt: (written: T) => string | undefined): Promise<boolean> =>
    reads.each<T>('pulls', path, null, (page) => {
      for (const written of page) {
        const [at, { text }, { user }] = [writtenAt(written), spokenIn(bodyOf(written)), written];
        if (user?.type !== 'User' || at === undefined || text === '' || isOwn(written, self)) continue;
        if (Date.parse(at) >= (last.get(user.id)?.at ?? 0)) last.set(user.id, { user, at: Date.parse(at), text });
      }
    });
  const submitted = new Map<number, string>();
  await take<Review>(`/pulls/${number}/reviews`, ({ id, submitted_at: at }) => {
    if (at !== undefined) submitted.set(id, at);
    return at;
  });
  // A comment drafted in a review was seen by nobody until the review was submitted.
  await take<LineComment>(`/pulls/${number}/comments`, (c) => submitted.get(c.pull_request_review_id ?? 0) ?? c.created_at);
  await take<Comment>(`/issues/${number}/comments`, (c) => c.created_at);

  for (const remark of [...last.values()].sort((a, b) => b.at - a.at)) {
    const [heard] = await writers.heard([remark]);
    if (heard !== undefined) return heard.text;
  }
  return null;
}
