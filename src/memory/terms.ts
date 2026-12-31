/**
 * Turning a sentence into comparable terms. Retrieval and the contradiction
 * screen both ask "do these two texts talk about the same thing", and both must
 * answer it the same way every time, so the tokeniser, the stemmer, and the word
 * lists live here and nowhere else.
 */

/** Longest first, so `-ations` is not mistaken for a plural. */
const SUFFIXES = ['ations', 'ation', 'ating', 'ated', 'ates', 'ate', 'ings', 'ing', 'ers', 'er', 'ed', 'es', 's'];
const MIN_STEM = 4;

/** Words that carry grammar, not a subject. */
const FUNCTION_WORDS = new Set(
  (
    'a an and any are as at be been being but by can could did do does each every for from had has have ' +
    'here how i if in into is it its just like may might more most must of on once one only onto or other ' +
    'our out over per shall should so some such than that the their them then there these they this those ' +
    'to too under up upon us very via was we were what when where whether which while who why will with ' +
    'would yet you your also both all always never not no nor none cannot without instead rather'
  ).split(' '),
);

/** Words nearly every goal title carries, so sharing one says nothing about the subject. */
const GENERIC_WORK_WORDS = new Set(
  (
    'add build change code create edit ensure extend feature file fix function handle implement improve ' +
    'introduce make module need new refactor src support task thing update use used uses using wire work write ' +
    'js jsx md mjs ts tsx json'
  )
    .split(' ')
    .map(stem),
);

/** Spellings that name one concept, folded before comparison. */
const ALIASES: Record<string, string> = {
  auth: 'authentication',
  config: 'configuration',
  db: 'database',
  deps: 'dependency',
  env: 'environment',
  pg: 'postgres',
  postgresql: 'postgres',
  repo: 'repository',
  repos: 'repository',
};

/** Product names whose inner capital is spelling, not a word boundary. */
const SOLID_NAMES = /\b(?:GitHub|GitLab|JavaScript|TypeScript|PostgreSQL|OpenAPI|GraphQL|OAuth|WebSocket)s?\b/g;

/** The lowercase words of a text, in order, with identifiers and paths taken apart. */
export function wordsOf(text: string): string[] {
  const spaced = text
    .replace(SOLID_NAMES, (name) => name.toLowerCase())
    .replace(/n['’]t\b/gi, ' not')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2');
  return (spaced.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => ALIASES[word] ?? word);
}

/** Fold the common inflections of a word onto one form. */
export function stem(word: string): string {
  if (/ies$|ied$/.test(word) && word.length > MIN_STEM) return `${word.slice(0, -3)}y`;
  if (/ss$/.test(word)) return word;
  const suffix = SUFFIXES.find((candidate) => word.endsWith(candidate) && word.length - candidate.length >= MIN_STEM);
  const base = suffix === undefined ? word : word.slice(0, -suffix.length).replace(/([^aeiouls])\1$/, '$1');
  return base.length <= MIN_STEM ? base : base.replace(/e$/, '');
}

/** The terms that say what a text is about: function words and generic work words removed. */
export function subjectTerms(text: string): Set<string> {
  return new Set([...claimTerms(text)].filter((term) => !GENERIC_WORK_WORDS.has(term)));
}

/** The terms of a claim: function words removed, every verb kept, since the verb is the claim. */
export function claimTerms(text: string): Set<string> {
  return new Set(
    wordsOf(text)
      .filter((word) => word.length > 1 && !FUNCTION_WORDS.has(word))
      .map(stem),
  );
}

/** How many terms two sets share. */
export function sharedCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  for (const term of a) if (b.has(term)) shared += 1;
  return shared;
}
