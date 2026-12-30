/**
 * The link from a commission back to the issue it came from.
 *
 * A commission built from an issue carries the annotation
 * `// from docs/issues/<slug>.md` in its spec's `provenance` field. Delivery
 * reads it to move that issue along its lifecycle (ADR-034). The slug rule keeps
 * the annotation from naming anything outside `docs/issues/`.
 */

const SLUG = '[a-zA-Z0-9][-a-zA-Z0-9]*';
const WHOLE_SLUG = new RegExp(`^${SLUG}$`);
const ANNOTATION = new RegExp(`//\\s*from\\s+docs/issues/(${SLUG})\\.md`);

/** Letters, digits, and hyphens, not starting with a hyphen: safe as a file stem. */
export function isIssueSlug(value: string): boolean {
  return WHOLE_SLUG.test(value);
}

export function issueProvenance(slug: string): string {
  return `// from docs/issues/${slug}.md`;
}

/**
 * The slug of the issue a commission's spec came from, or null. An explicit
 * `provenance` field is the only thing read when there is one; otherwise the
 * annotation may sit anywhere in the spec, as hand-written commissions put it.
 */
export function sourceIssueOf(spec: unknown): string | null {
  const explicit = provenanceField(spec);
  return ANNOTATION.exec(explicit ?? specText(spec))?.[1] ?? null;
}

function provenanceField(spec: unknown): string | null {
  if (spec === null || typeof spec !== 'object') return null;
  const value = (spec as Record<string, unknown>)['provenance'];
  return typeof value === 'string' ? value : null;
}

function specText(spec: unknown): string {
  try {
    return JSON.stringify(spec) ?? '';
  } catch {
    return '';
  }
}
