/**
 * Putting a revision's answers on its pull request, through GitHub's REST API: a
 * reply in the thread of a comment on a line, and one comment in the conversation
 * for everything else.
 */

import type { ItemOutcome, PullRequestRef, ReviewItem } from '../../contract/pull-request.js';
import { FACTORY_COMMENT_MARKER } from '../../pull-requests/comment-marker.js';
import { oneLine } from '../../triage/quoted-evidence.js';
import type { GitTokenSource } from '../git-token.js';
import type { FetchResponse, FetchTransport } from '../pr-tools.js';

export interface Answer {
  item: ReviewItem;
  outcome: ItemOutcome;
  text: string;
}

/** A comment GitHub took, with the id it gave it, where it said. */
export interface Posted {
  id?: number;
}

export interface AnswerPoster {
  /** Reply where the comment is. Null when it is no longer there to reply to. */
  inThread(answer: Answer, comment: { githubId: number }): Promise<Posted | null>;
  /** Answer several items at once, in the conversation. */
  inConversation(answers: readonly Answer[]): Promise<Posted>;
}

/** Nobody reads a longer answer in a thread. */
export const MAX_ANSWER_CHARS = 4_000;
/** GitHub refuses a comment longer than 65,536 characters. */
const MAX_COMMENT_CHARS = 60_000;
const MAX_NAME_CHARS = 80;

/** A failure throws, with a message that is safe to show. */
export function answerPoster(to: {
  pullRequest: PullRequestRef;
  repoSlug: string;
  /** Asked before each post, because a job can be lost between two. */
  gitToken: GitTokenSource;
  /** The head of the pull request's branch, which an answer of `done` names. */
  headSha: string;
  fetchTransport: FetchTransport;
}): AnswerPoster {
  const { pullRequest, repoSlug, gitToken, headSha, fetchTransport } = to;
  const post = async (path: string, body: string): Promise<FetchResponse> => {
    const credential = await gitToken.token();
    if (!credential.ok) throw new Error(credential.reason);
    const { token } = credential;
    try {
      return await fetchTransport(`https://api.github.com/repos/${repoSlug}/${path}`, {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ body: `${FACTORY_COMMENT_MARKER}\n${body}` }),
      });
    } catch (err) {
      throw new Error(`GitHub could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '***')}`);
    }
  };

  return {
    async inThread(answer, { githubId }) {
      const response = await post(`pulls/${pullRequest.number}/comments/${githubId}/replies`, wordsOf(answer, headSha, MAX_ANSWER_CHARS));
      return response.status === 404 ? null : postedBy(response);
    },
    async inConversation(answers) {
      const each = Math.min(MAX_ANSWER_CHARS, Math.floor(MAX_COMMENT_CHARS / answers.length));
      const body = answers.map((answer) => `**${subjectOf(answer.item, pullRequest.url)}**\n\n${wordsOf(answer, headSha, each)}`).join('\n\n');
      return postedBy(await post(`issues/${pullRequest.number}/comments`, body));
    },
  };
}

/** What the comment says of one item. What became of it comes first, in the engine's words, because the engine knows it. */
function wordsOf({ outcome, text }: Answer, headSha: string, max: number): string {
  const lead = { done: `Done in ${headSha.slice(0, 12)}. `, answered: '', declined: 'Not changed. ', 'out-of-scope': 'Outside what this pull request is for. ' }[outcome];
  return clipped(`${lead}${harmless(text)}`, max);
}

export const clipped = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** What an answer in the conversation is an answer to. */
function subjectOf(item: ReviewItem, url: string): string {
  switch (item.kind) {
    case 'check':
      return `The failing check ${named(item.name)}`;
    case 'conflict':
      return 'The conflict with the base branch';
    case 'comment': {
      if (item.on === 'line') return `The comment by ${named(item.by)} on ${named(item.path ?? 'the diff')}`;
      const anchor = item.on === 'review' ? `pullrequestreview-${item.githubId}` : `issuecomment-${item.githubId}`;
      return `[${item.on === 'review' ? 'The review' : 'The comment'}](${url}#${anchor}) by ${named(item.by)}`;
    }
  }
}

/** A name somebody else chose, as code, where it can neither format the comment nor mention anyone. */
const named = (name: string): string => `\`${harmless(oneLine(name, MAX_NAME_CHARS)).replaceAll('`', "'")}\``;

/** The text, able to notify nobody and to hide nothing: a mention is broken by a character that does not show. */
function harmless(text: string): string {
  return text.replace(/@(?=[\w-])/g, '@\u200b').replaceAll('<!--', '&lt;!--');
}

async function postedBy(response: FetchResponse): Promise<Posted> {
  const json = (await response.json().catch(() => null)) as { id?: unknown; message?: unknown } | null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}${typeof json?.message === 'string' ? `: ${json.message}` : ''}`);
  return typeof json?.id === 'number' ? { id: json.id } : {};
}
