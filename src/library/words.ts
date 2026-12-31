/**
 * Word-level matching over paths and identifiers. `authorName`, `author_name`,
 * and `author-name` are all the words `author` + `name`; none of them contains
 * the word `auth`. Gates that reason about names compare words, never substrings.
 */

const WORD = /[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|\d+/g;

/** The lowercased words of an identifier, path, or phrase, in order. */
export function wordsOf(text: string): string[] {
  return (text.match(WORD) ?? []).map((word) => word.toLowerCase());
}

/**
 * Whether `needle` occurs in `text` as whole words, ignoring case. The needle may
 * itself carry punctuation (`.env`), and a plural of its last word still matches
 * (`secret` in `secrets.json`).
 */
export function containsWords(text: string, needle: string): boolean {
  if (needle.length === 0) return false;
  const haystack = text.toLowerCase();
  const target = needle.toLowerCase();
  for (let at = haystack.indexOf(target); at !== -1; at = haystack.indexOf(target, at + 1)) {
    if (isWordBoundary(text, at) && endsOnWord(text, at + target.length)) return true;
  }
  return false;
}

function endsOnWord(text: string, end: number): boolean {
  if (isWordBoundary(text, end)) return true;
  return ['s', 'es'].some(
    (plural) =>
      text.slice(end, end + plural.length).toLowerCase() === plural &&
      isWordBoundary(text, end + plural.length),
  );
}

/** Whether a word can start or end between `text[at - 1]` and `text[at]`. */
function isWordBoundary(text: string, at: number): boolean {
  const before = text[at - 1];
  const after = text[at];
  if (before === undefined || after === undefined) return true;
  if (!isAlphanumeric(before) || !isAlphanumeric(after)) return true;
  if (isDigit(before) !== isDigit(after)) return true;
  if (isLower(before) && isUpper(after)) return true;
  // The last capital of an acronym starts the next word: `OAuth` is `O` + `Auth`.
  const next = text[at + 1];
  return isUpper(before) && isUpper(after) && next !== undefined && isLower(next);
}

function isAlphanumeric(char: string): boolean {
  return isDigit(char) || isLower(char) || isUpper(char);
}

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

function isLower(char: string): boolean {
  return char >= 'a' && char <= 'z';
}

function isUpper(char: string): boolean {
  return char >= 'A' && char <= 'Z';
}
