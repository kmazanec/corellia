/** Webhooks: only GitHub's own deliveries act, they act at once, and replaying one changes nothing. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isSignedBy } from '../src/identity/webhooks.js';
import { DB_URL, openConsole, type Browser, type ConsoleHarness } from './console-harness.js';
import { APP } from './fake-github.js';

describe('webhook signatures', () => {
  const body = new TextEncoder().encode('Hello, World!');
  // The example GitHub documents for validating deliveries.
  const signature = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';

  it('accepts exactly the signed bytes', () => {
    expect(isSignedBy("It's a Secret to Everybody", body, signature)).toBe(true);
    expect(isSignedBy('another secret', body, signature)).toBe(false);
    expect(isSignedBy("It's a Secret to Everybody", new TextEncoder().encode('Hello, World?'), signature)).toBe(false);
    for (const bad of [undefined, '', 'sha256=', signature.slice(0, -2), signature.replace('sha256', 'sha1'), `${signature}00`]) {
      expect(isSignedBy("It's a Secret to Everybody", body, bad), String(bad)).toBe(false);
    }
  });
});

describe.skipIf(!DB_URL)('the webhook endpoint', () => {
  let console_: ConsoleHarness;
  let installation: number;
  let acme: { id: number; login: string };

  beforeEach(async () => {
    console_ = await openConsole('webhook');
    const { github } = console_;
    const org = github.org('acme');
    acme = org;
    installation = github.install(org, ['widgets']);
    github.allow(github.user('ada'), 'acme/widgets', 'push');
    await console_.job('widget-job', 'acme/widgets', String(org.id));
  });
  afterEach(async () => {
    await console_.close();
  });

  const deliver = (event: string, payload: unknown, headers?: Record<string, string>) => {
    const body = JSON.stringify(payload);
    return console_.app.request('/api/github/webhook', { method: 'POST', body, headers: headers ?? console_.github.sign(event, body) });
  };
  const installationEvent = (action: string) => ({ action, installation: { id: installation, account: { id: acme.id, login: 'acme' } } });
  const jobs = async (browser: Browser) => (await browser.json<{ jobs: unknown[] }>('/api/jobs')).jobs.length;
  const status = async () => (await console_.identity.installations.list()).find((o) => o.login === 'acme')?.status;

  it('refuses unsigned, wrongly signed, and altered deliveries, and does nothing for them', async () => {
    const ada = await console_.signIn('ada');
    expect(await jobs(ada)).toBe(1);
    const body = JSON.stringify(installationEvent('deleted'));
    const forged = [
      {},
      { 'x-github-event': 'installation' },
      console_.github.sign('installation', body, 'guessed-secret'),
      console_.github.sign('installation', `${body} `),
    ];
    for (const headers of forged) {
      const res = await console_.app.request('/api/github/webhook', { method: 'POST', body, headers });
      expect(res.status).toBe(401);
    }
    expect(await status()).toBe('active');
    expect(await jobs(ada)).toBe(1);
  });

  it('refuses every delivery when the App has no webhook secret', async () => {
    const bare = await openConsole('nosecret', { envApp: { ...APP, webhookSecret: null } });
    try {
      const body = '{}';
      expect((await bare.app.request('/api/github/webhook', { method: 'POST', body, headers: bare.github.sign('ping', body, '') })).status).toBe(404);
    } finally {
      await bare.close();
    }
  });

  it('takes an org away at once when the App is uninstalled or suspended', async () => {
    const { github } = console_;
    const ada = await console_.signIn('ada');
    expect(await jobs(ada)).toBe(1);

    github.suspend(installation);
    expect((await deliver('installation', installationEvent('suspend'))).status).toBe(204);
    expect(await status()).toBe('suspended');
    expect(await jobs(ada)).toBe(0);

    github.suspend(installation, false);
    await deliver('installation', installationEvent('unsuspend'));
    expect(await jobs(ada)).toBe(1);

    github.uninstall(installation);
    await deliver('installation', installationEvent('deleted'));
    expect(await status()).toBe('uninstalled');
    expect(await jobs(ada)).toBe(0);
  });

  it('is unmoved by a replay: the installation is what GitHub says now', async () => {
    const { github } = console_;
    const ada = await console_.signIn('ada');
    github.suspend(installation);
    await deliver('installation', installationEvent('suspend'));
    github.suspend(installation, false);
    await deliver('installation', installationEvent('unsuspend'));

    for (const old of ['suspend', 'deleted', 'suspend']) expect((await deliver('installation', installationEvent(old))).status).toBe(204);
    expect(await status()).toBe('active');
    expect(await jobs(ada)).toBe(1);

    github.uninstall(installation);
    await deliver('installation', installationEvent('deleted'));
    for (const old of ['created', 'unsuspend', 'deleted']) await deliver('installation', installationEvent(old));
    expect(await status()).toBe('uninstalled');
    expect(await jobs(ada)).toBe(0);
  });

  it('believes a loss, never a gain, while GitHub cannot be asked', async () => {
    const { github } = console_;
    await console_.signIn('ada').then(jobs);
    github.down = true;
    expect((await deliver('installation', installationEvent('unsuspend'))).status).toBe(503);
    expect(await status()).toBe('active');
    expect((await deliver('installation', installationEvent('suspend'))).status).toBe(204);
    expect(await status()).toBe('suspended');
    expect((await deliver('installation', installationEvent('unsuspend'))).status).toBe(503);
    expect(await status()).toBe('suspended');

    github.down = false;
    await console_.identity.installations.sync();
    expect(await status()).toBe('active');
  });

  it('drops a repo taken out of the installation, and keeps the rest', async () => {
    const { github } = console_;
    const org = github.org('acme');
    github.allow(github.user('ada'), 'acme/docs', 'push');
    await console_.job('docs-job', 'acme/docs', String(org.id));
    github.uninstall(installation);
    installation = github.install(org, ['widgets', 'docs']);
    const ada = await console_.signIn('ada');
    expect(await jobs(ada)).toBe(2);

    // Only the installation changes; the user's own access to the repo stays.
    github.uninstall(installation);
    installation = github.install(org, ['docs']);
    await deliver('installation_repositories', { ...installationEvent('removed'), repositories_removed: [{ full_name: 'acme/widgets' }] });
    const left = await ada.json<{ jobs: { jobId: string }[] }>('/api/jobs');
    expect(left.jobs.map((j) => j.jobId)).toEqual(['docs-job']);
  });

  it('removes a member who left the org, and only them', async () => {
    const { github } = console_;
    github.allow(github.user('bob'), 'acme/widgets', 'push');
    const [ada, bob] = [await console_.signIn('ada'), await console_.signIn('bob')];
    expect([await jobs(ada), await jobs(bob)]).toEqual([1, 1]);
    github.removeMember(github.user('ada'), github.org('acme'));
    await deliver('organization', { action: 'member_removed', organization: { id: acme.id }, membership: { user: { id: github.user('ada').id } } });
    expect([await jobs(ada), await jobs(bob)]).toEqual([0, 1]);
  });

  it('ends every session of a user who withdrew the App\'s authorization', async () => {
    const { github } = console_;
    const [phone, laptop, other] = [await console_.signIn('ada'), await console_.signIn('ada'), await console_.signIn('bob')];
    const user = github.user('ada');
    github.revoke(user);
    const payload = { action: 'revoked', sender: { id: user.id, login: 'ada' } };
    expect((await deliver('github_app_authorization', payload)).status).toBe(204);
    expect((await phone.request('/api/jobs')).status).toBe(401);
    expect((await laptop.request('/api/jobs')).status).toBe(401);
    expect((await other.request('/api/jobs')).status).toBe(200);
  });

  it('does not let a check already under way restore access a webhook just took', async () => {
    const { github } = console_;
    const ada = await console_.signIn('ada');
    expect(await jobs(ada)).toBe(1);
    await console_.identity.access.expireUser(String(github.user('ada').id));

    github.onAnswer = async (path) => {
      if (!path.endsWith('/repositories')) return;
      github.onAnswer = null;
      await new Promise((r) => setTimeout(r, 20));
      github.removeMember(github.user('ada'), github.org('acme'));
      await deliver('organization', { action: 'member_removed', organization: { id: acme.id }, membership: { user: { id: github.user('ada').id } } });
    };
    expect(await jobs(ada)).toBe(0);
  });

  it('ignores events it has no use for and refuses bodies that are not objects', async () => {
    expect((await deliver('ping', { zen: 'Keep it logically awesome.' })).status).toBe(204);
    expect((await deliver('push', { ref: 'refs/heads/main' })).status).toBe(204);
    expect((await deliver('installation', { action: 'created' })).status).toBe(204);
    expect((await deliver('installation', [1])).status).toBe(400);
    const huge = 'x'.repeat(6 * 1024 * 1024);
    expect((await console_.app.request('/api/github/webhook', { method: 'POST', body: huge, headers: { 'content-length': String(huge.length) } })).status).toBe(413);
  });
});
