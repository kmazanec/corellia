/**
 * A model's words, made fit to stand on GitHub under the factory's name (ADR-066).
 *
 * What a model writes can come from whatever it has read. So its words are only
 * words: they notify nobody, hide nothing, load nothing from another host, and link
 * to nothing outside the repo. Each construct that would is broken by a character that
 * does not show, so that a reader still sees what was written, in code as in prose.
 */

const BREAK = '\u200b';

export function plainWords(text: string, repoSlug: string): string {
  /** Whether a link into the repo starts here. One with `..` in it could lead out again. */
  const leadsIntoRepo = (rest: string): boolean => {
    const [address] = /^\s*[^\s)]*/.exec(rest)!;
    return address.trimStart().toLowerCase().startsWith(`https://github.com/${repoSlug.toLowerCase()}/`) && !/(\.|%2e){2}/i.test(address);
  };
  const unlessIntoRepo = (construct: string, rest: string): string => (leadsIntoRepo(rest) ? construct : `${construct}${BREAK}`);

  return (
    text
      // A character written as its code, which could be any of those below.
      .replace(/&(?=[a-z#])/gi, `&${BREAK}`)
      // A mention, or an address for mail.
      .replace(/@(?=[\w-])/g, `@${BREAK}`)
      // A tag, a comment, or an address in angle brackets.
      .replace(/<(?=[a-z/!?])/gi, `<${BREAK}`)
      // A picture, which every reader's browser would fetch.
      .replace(/!(?=\[)/g, `!${BREAK}`)
      // A link under other words, with its address beside them or further down.
      .replace(/\](?=[(:])/g, (bracket, at: number, whole: string) => unlessIntoRepo(bracket, whole.slice(at + 2)))
      // An address by itself, which GitHub makes a link of.
      .replace(/[a-z][a-z0-9+.-]*:(?=\/\/)/gi, (scheme, at: number, whole: string) => unlessIntoRepo(scheme, whole.slice(at)))
      .replace(/www(?=\.)/gi, `$&${BREAK}`)
      // A command to another bot, which goes by the start of a line.
      .replace(/^([^\S\n]*\/)(?=[a-z])/gim, `$1${BREAK}`)
  );
}
