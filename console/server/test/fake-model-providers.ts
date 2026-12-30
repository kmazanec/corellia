/** The model providers' key checks, held in memory: which keys work, and what is wrong with the others. */

const HOSTS = { 'openrouter.ai': 'openrouter', 'api.anthropic.com': 'anthropic' } as const;

export type Standing = 'works' | 'unknown-key' | 'at-its-limit' | 'manages-keys-only';

export class FakeModelProviders {
  /** Every key asked about, with who was asked, in order. */
  readonly asked: string[] = [];
  /** How a provider answers instead, as it would in an outage. */
  outage: (() => Response | never) | null = null;
  readonly #standing = new Map<string, Standing>();

  answersFor(url: string): boolean {
    return new URL(url).host in HOSTS;
  }

  /** Issue `key`, or change what the provider thinks of it. */
  issue(key: string, standing: Standing = 'works'): string {
    this.#standing.set(key, standing);
    return key;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const provider = HOSTS[new URL(String(input)).host as keyof typeof HOSTS];
    const headers = new Headers(init?.headers);
    const key = (provider === 'anthropic' ? headers.get('x-api-key') : headers.get('authorization')?.replace(/^Bearer /, '')) ?? '';
    this.asked.push(`${provider}:${key}`);
    if (this.outage) return this.outage();
    const standing = this.#standing.get(key) ?? 'unknown-key';
    // Providers quote the key back when they refuse it.
    if (standing === 'unknown-key') return Response.json({ error: { message: `Incorrect API key provided: ${key}` } }, { status: 401 });
    if (provider === 'anthropic') return Response.json({ data: [], has_more: false });
    return Response.json({
      data: { label: `${key.slice(0, 8)}...`, limit: 5, limit_remaining: standing === 'at-its-limit' ? 0 : 3, usage: 2, is_management_key: standing === 'manages-keys-only' },
    });
  };
}
