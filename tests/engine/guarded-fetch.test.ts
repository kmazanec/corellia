/**
 * The guarded GET every outside-reaching tool shares: what each hop is vetted
 * for, which address the connection goes to, and where a download stops.
 */

import { gzipSync } from 'node:zlib';
import { createServer, type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { guardedFetch, type FetchPolicy } from '../../src/engine/guarded-fetch.js';
import { isBlockedAddress } from '../../src/engine/web-security.js';
import {
  decodedBody,
  pinnedHttpsTransport,
  pinnedLookup,
  type WebFetchInit,
} from '../../src/engine/web-transport.js';
import { stubWeb } from '../helpers/stub-web.js';

const policy: FetchPolicy = { accept: '*/*', maxBytes: 1024, timeLimitMs: 5_000, oversize: 'refuse' };

describe('guardedFetch — what a request may carry and where it may go', () => {
  it('refuses a URL carrying a user name or password before any lookup', async () => {
    const web = stubWeb({});
    const res = await guardedFetch('https://user:hunter2@example.com/x', policy, web.deps);
    expect(res).toMatchObject({ ok: false, reason: expect.stringContaining('without credentials') });
    expect(res.ok === false && res.reason).not.toContain('hunter2');
    expect(web.requests).toHaveLength(0);
  });

  it('sends a fixed header set with no credential in it', async () => {
    const web = stubWeb({ 'https://example.com/x': { body: 'ok' } });
    await guardedFetch('https://example.com/x', policy, web.deps);
    expect(Object.keys(web.requests[0]!.init.headers).sort()).toEqual(['accept', 'accept-encoding', 'user-agent']);
  });

  it('hands the transport the addresses it vetted, and resolves each hop exactly once', async () => {
    // A rebinding name: public for the first question, private for any later one.
    let asked = 0;
    const web = stubWeb({ 'https://rebind.example/': { body: 'ok' } }, {
      resolve: async () => (asked++ === 0 ? ['93.184.216.34'] : ['127.0.0.1']),
    });
    const res = await guardedFetch('https://rebind.example/', policy, web.deps);
    expect(res.ok).toBe(true);
    expect(asked).toBe(1);
    expect(web.requests[0]!.init.addresses).toEqual(['93.184.216.34']);
  });

  it('applies the caller\'s URL rule to a redirect target, not only to the first URL', async () => {
    const web = stubWeb({
      'https://good.example/a': { status: 302, headers: { location: 'https://elsewhere.example/a' } },
      'https://elsewhere.example/a': { body: 'bytes' },
    });
    const res = await guardedFetch('https://good.example/a', {
      ...policy,
      admitUrl: (url) => (url.host === 'good.example' ? null : `host ${url.host} is not allowed`),
    }, web.deps);
    expect(res).toEqual({ ok: false, reason: 'host elsewhere.example is not allowed' });
    expect(web.requests.map((r) => r.url)).toEqual(['https://good.example/a']);
  });

  it('refuses a redirect down to http', async () => {
    const web = stubWeb({ 'https://good.example/a': { status: 301, headers: { location: 'http://good.example/a' } } });
    expect(await guardedFetch('https://good.example/a', policy, web.deps)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('only https'),
    });
  });
});

describe('guardedFetch — limits', () => {
  it('stops reading at the cap instead of buffering an endless body', async () => {
    let produced = 0;
    async function* endless(): AsyncIterable<Uint8Array> {
      for (;;) {
        produced += 1;
        yield Buffer.alloc(512);
      }
    }
    const web = stubWeb({ 'https://example.com/big': { body: endless() } });
    const refused = await guardedFetch('https://example.com/big', policy, web.deps);
    expect(refused).toMatchObject({ ok: false, reason: expect.stringContaining('larger than') });
    expect(produced).toBeLessThanOrEqual(3);
  });

  it('refuses on a declared length over the cap without reading the body', async () => {
    const web = stubWeb({ 'https://example.com/big': { body: 'x', headers: { 'content-length': '999999999' } } });
    expect((await guardedFetch('https://example.com/big', policy, web.deps)).ok).toBe(false);
  });

  it('gives up on a body that stalls after the headers arrive', async () => {
    async function* stalled(): AsyncIterable<Uint8Array> {
      yield Buffer.from('first');
      await new Promise(() => {});
    }
    const web = stubWeb({ 'https://example.com/slow': { body: stalled() } });
    const res = await guardedFetch('https://example.com/slow', { ...policy, timeLimitMs: 30 }, web.deps);
    expect(res).toMatchObject({ ok: false, reason: expect.stringContaining('time limit') });
  });
});

describe('isBlockedAddress — spellings of a non-public address', () => {
  it.each([
    '::ffff:a9fe:a9fe', // the metadata endpoint, IPv4-mapped in hex
    '64:ff9b::a9fe:a9fe', // the same through NAT64
    '2002:7f00:1::', // loopback through 6to4
    '2001:0:4136:e378::', // Teredo
    'febf::1', // the far end of link-local
    'fe80::1%eth0',
    '::7f00:1',
    '198.18.0.1',
    '192.0.0.8',
    '255.255.255.255',
  ])('refuses %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it('refuses a mapped metadata address written as a URL', async () => {
    const web = stubWeb({});
    const res = await guardedFetch('https://[::ffff:169.254.169.254]/latest/meta-data/', policy, web.deps);
    expect(res).toMatchObject({ ok: false, reason: expect.stringContaining('metadata') });
    expect(web.requests).toHaveLength(0);
  });
});

describe('the real transport', () => {
  it('connects to the pinned address and offers the URL\'s host name for TLS', async () => {
    let hello = Buffer.alloc(0);
    const server = createServer((socket) => {
      socket.once('data', (data) => {
        hello = Buffer.from(data);
        socket.destroy();
      });
      socket.on('error', () => {});
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const init: WebFetchInit = { signal: new AbortController().signal, headers: {}, addresses: ['127.0.0.1'] };
    try {
      // `.invalid` never resolves, so reaching the server at all proves no resolver was asked.
      await expect(pinnedHttpsTransport(`https://pinned.invalid:${port}/`, init)).rejects.toThrow();
      expect(hello.toString('latin1')).toContain('pinned.invalid');
    } finally {
      server.close();
    }
  });

  it('answers every lookup form with vetted addresses only', () => {
    const lookup = pinnedLookup(['93.184.216.34', '2606:2800:220:1::1']);
    const answers: unknown[] = [];
    lookup('any.example', { all: true }, (...args: unknown[]) => answers.push(args));
    lookup('any.example', { family: 6 }, (...args: unknown[]) => answers.push(args));
    pinnedLookup(['93.184.216.34'])('any.example', { family: 6 }, (err: unknown) => answers.push(err));
    expect(answers[0]).toEqual([null, [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1::1', family: 6 },
    ]]);
    expect(answers[1]).toEqual([null, '2606:2800:220:1::1', 6]);
    expect(answers[2]).toBeInstanceOf(Error);
  });

  it('decodes a compressed body, so caps and digests see the real bytes', async () => {
    const res = Object.assign(Readable.from([gzipSync('hello')]), {
      headers: { 'content-encoding': 'gzip' },
    }) as unknown as IncomingMessage;
    const chunks: Buffer[] = [];
    for await (const chunk of decodedBody(res)) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('hello');
  });
});
