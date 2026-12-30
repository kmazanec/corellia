/**
 * Whether a commission asks for a script to pass. When it does, a script that was
 * already failing is the work, not something to look past.
 *
 * Matching is by phrase and errs towards yes. A wrong yes leaves the script a
 * criterion the tree must meet. A wrong no could excuse the thing that was asked for.
 */

import { wordsOf } from './words.js';

const REPAIR = '(?:fix(?:es|ing)?|repair(?:s|ing)?|restor(?:e|es|ing)|unbreak|resolv(?:e|es|ing))';
const STATE = '(?:green|pass(?:es|ing)?|succeeds?|clean|fail(?:s|ing|ures?)?|red|broken|exits? 0)';
/** Up to four more words of the same phrase: `fix the two broken unit tests`. */
const NEARBY = "(?:(?!and\\b|or\\b|but\\b|then\\b|with\\b)[\\w'-]+ ){0,4}";

export function asksForPassing(commissionText: string, script: string): boolean {
  const text = commissionText
    .toLowerCase()
    .replace(/type[\s-]check/g, 'typecheck')
    .replace(/[`"*_]/g, '')
    .replace(/[^\S\n]+/g, ' ');
  return subjectsOf(script).some((subject) =>
    [
      `\\b${REPAIR} ${NEARBY}${subject}`,
      `\\b${STATE} ${NEARBY}${subject}`,
      `${subject} ${NEARBY}(?:${STATE}|errors?)\\b`,
    ].some((phrase) => new RegExp(phrase).test(text)),
  );
}

/** What a person calls a script: the words of its name, and the usual ones for tests and types. */
function subjectsOf(script: string): string[] {
  const nouns = [...script.toLowerCase().split(/[^a-z0-9]+/), ...wordsOf(script)]
    .filter((word) => word.length > 2)
    .flatMap((word) => {
      if (/^tests?$/.test(word)) return ['tests?', 'test suite'];
      if (/^(?:typecheck|types?|tsc)$/.test(word)) return ['typecheck', 'types?(?= errors?)'];
      return [word];
    });
  return [...new Set([...nouns, 'ci'])].map((noun) => `\\b${noun}\\b`);
}
