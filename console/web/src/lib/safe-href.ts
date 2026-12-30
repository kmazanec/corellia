/**
 * The address to link to for a URL found in a job's log, or null when it should
 * stay plain text. A model or a repo wrote it, so only an ordinary https page is
 * linked: no script or data scheme, and no name before the host, which can make
 * one site read like another.
 */
export function safeHref(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const { protocol, username, password, href } = new URL(url);
  return protocol === 'https:' && username === '' && password === '' ? href : null;
}
