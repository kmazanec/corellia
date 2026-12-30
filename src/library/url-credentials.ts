/**
 * Whether a URL carries a credential. A URL the factory records — in an event, a
 * transcript, a citation in the product — must not, so such a URL is refused at
 * the door rather than redacted later.
 */

const CREDENTIAL_PARAM =
  /^(sig|signature|(access|auth|id|refresh|security)?[-_]?token|auth|api[-_]?key|key|secret|password|x-(amz|goog)-(signature|credential|security-token))$/i;

/**
 * What in `url` looks like a credential, in words fit for a refusal message, or
 * null. Names the place, never the value.
 */
export function urlCredential(url: URL): string | null {
  if (url.username !== '' || url.password !== '') return 'a user name or password';
  for (const name of url.searchParams.keys()) {
    if (CREDENTIAL_PARAM.test(name)) return `a credential in its "${name}" parameter`;
  }
  return null;
}
