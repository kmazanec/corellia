/** Parse a deploy config by its extension. */

import { parseToml } from './config-toml.js';
import { parseYaml } from './config-yaml.js';

/**
 * The parsed config. Throws when it is not valid or is empty. The message gives a
 * position and never the text there, which may be a secret bound for the event log.
 */
export function parseConfig(path: string, source: string): unknown {
  const value = parse(path, source);
  if (value === null || typeof value !== 'object' || Object.keys(value).length === 0) {
    throw new Error('the config is empty');
  }
  return value;
}

function parse(path: string, source: string): unknown {
  if (path.endsWith('.json')) return parseJson(source);
  if (path.endsWith('.toml')) return parseToml(source);
  const documents = parseYaml(source);
  return documents.length === 1 ? documents[0] : documents;
}

/** JSON.parse quotes the text around an error, so its message is replaced, not passed on. */
function parseJson(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch (err) {
    const position = /position (\d+)/.exec(String(err))?.[1];
    const at = position === undefined ? '' : ` at line ${source.slice(0, Number(position)).split('\n').length}`;
    throw new Error(`not valid JSON${at}`);
  }
}
