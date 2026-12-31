/**
 * Sealing for secrets the database stores (GitHub App keys, OAuth refresh
 * tokens, org model keys).
 *
 * AES-256-GCM under `CORELLIA_SECRET_KEY`, which lives only in the host's
 * environment (ADR-012): a copy of the database alone decrypts nothing. Every
 * ciphertext is bound to a context string naming the row it belongs to, so a
 * sealed value copied into another row fails to open instead of being used.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;

export const SECRET_KEY_ENV = 'CORELLIA_SECRET_KEY';

export interface SecretBox {
  /** Encrypt `plaintext`; only {@link open} with the same `context` recovers it. */
  seal(plaintext: string, context: string): string;
  /** Decrypt a sealed value. Throws when the key, the context, or a byte is wrong. */
  open(sealed: string, context: string): string;
}

/** Parse a 32-byte key given as 64 hex characters or base64 / base64url. */
export function parseSecretKey(raw: string): Buffer {
  const text = raw.trim();
  const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(`${SECRET_KEY_ENV} must be ${KEY_BYTES} bytes as hex or base64 (generate one with: openssl rand -base64 32)`);
  }
  return key;
}

export function createSecretBox(rawKey: string): SecretBox {
  const key = parseSecretKey(rawKey);
  return {
    seal(plaintext, context) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context, 'utf8'));
      const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
    },
    open(sealed, context) {
      const [version, iv, tag, body] = sealed.split('.');
      if (version !== VERSION || iv === undefined || tag === undefined || body === undefined) {
        throw new Error('sealed secret has an unknown format');
      }
      const tagBytes = Buffer.from(tag, 'base64url');
      if (tagBytes.length !== 16) throw new Error('sealed secret has an unknown format');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(tagBytes);
      try {
        return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
      } catch {
        throw new Error('sealed secret did not open: wrong key, wrong context, or altered data');
      }
    },
  };
}

/** The process's box, or null when the host has set no key (secret storage is then off). */
export function secretBoxFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): SecretBox | null {
  const raw = env[SECRET_KEY_ENV];
  return raw === undefined || raw.trim() === '' ? null : createSecretBox(raw);
}
