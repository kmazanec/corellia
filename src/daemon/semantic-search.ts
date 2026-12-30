/**
 * Assembles the semantic index a live engine searches with, from the
 * environment: the embedding endpoint (src/brains/embeddings.ts) and where its
 * vectors live, which follows the event log's substrate.
 *
 *   DATABASE_URL set → a table in the shared Postgres
 *   else             → files under the target repo's `.corellia/semantic-index/`
 */

import { join } from 'node:path';
import { embeddingsConfig, httpEmbedder } from '../brains/embeddings.js';
import type { VectorLog } from '../contract/semantic-index.js';
import type { SandboxConfig } from '../engine/assembly.js';
import { scrubEnv } from '../engine/scrub-env.js';
import { ScanningVectorStore } from '../library/semantic-search/scanning-vector-store.js';
import { SemanticIndex } from '../library/semantic-search/semantic-index.js';
import { FileVectorLog } from '../substrate/file-vector-log.js';
import { PgVectorLog } from '../substrate/pg-vector-log.js';

/**
 * The sandbox field that turns `semantic_search` on, or an empty object when no
 * embedding model is configured. A half-made configuration is reported and
 * treated as off: search by meaning is an aid, and a run does not depend on it.
 *
 * @param repo - names the repo in a shared database: its GitHub slug, or null to
 *   fall back to its path, which only one machine can recognise.
 * @param env - the embedding settings and the keys they may name.
 * @param databaseUrl - where vectors are shared, for a caller whose `env` holds
 *   one job's keys and not the factory's own secrets.
 */
export function semanticSearchFromEnv(
  repoRoot: string,
  repo: string | null,
  env: NodeJS.ProcessEnv = process.env,
  databaseUrl: string | undefined = env['DATABASE_URL'],
): Pick<SandboxConfig, 'semanticIndex'> {
  try {
    const config = embeddingsConfig(env);
    if (config === null) return {};
    refuseLeakableKey(env);

    const embedder = httpEmbedder(config);
    const log: VectorLog = databaseUrl
      ? new PgVectorLog(databaseUrl, { repo: repo ?? repoRoot, space: embedder.space })
      : new FileVectorLog(join(repoRoot, '.corellia', 'semantic-index'), embedder.space);
    console.log(`[semantic-search] on: text from the target repo is sent to ${new URL(config.baseUrl).host}`);
    return { semanticIndex: new SemanticIndex(embedder, new ScanningVectorStore(log)) };
  } catch (err) {
    console.warn(`[semantic-search] off: ${err instanceof Error ? err.message : String(err)}`);
    return {};
  }
}

/** A key must sit in a variable the sandbox removes from the repo's own scripts. */
function refuseLeakableKey(env: NodeJS.ProcessEnv): void {
  const name = env['CORELLIA_EMBEDDINGS_API_KEY_ENV'];
  if (name && name in scrubEnv({ [name]: 'present' })) {
    throw new Error('the embeddings key must be in a variable whose name ends in _KEY, _TOKEN, or _SECRET');
  }
}
