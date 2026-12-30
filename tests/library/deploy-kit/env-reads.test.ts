import { describe, expect, it } from 'vitest';
import { envReads, scriptEnvReads } from '../../../src/library/deploy-kit/env-reads.js';

describe('envReads', () => {
  it.each([
    ['process.env.A + process.env?.B', ['A', 'B']],
    ["process.env['A'] ?? process.env[\"B\"]", ['A', 'B']],
    ['const { A, B: b = "x" } = process.env;', ['A', 'B']],
    ['import.meta.env.VITE_A; import.meta.env.MODE', ['VITE_A']],
    ['Deno.env.get("A"); Bun.env.B', ['A', 'B']],
    ['os.environ["A"]; os.environ.get("B", ""); os.getenv("C")', ['A', 'B', 'C']],
    ['ENV["A"]; ENV.fetch("B")', ['A', 'B']],
    ['os.Getenv("A"); os.LookupEnv("B")', ['A', 'B']],
    ['env::var("A"); std::env::var_os("B")', ['A', 'B']],
    ['System.getenv("A")', ['A']],
  ])('names the reads in %j', (source, names) => {
    expect(envReads(source)).toEqual({ names, dynamic: false });
  });

  it.each([
    'process.env[name]',
    'load(process.env)',
    'const { A, ...rest } = process.env;',
    'os.environ.get(name)',
    'os.Getenv(key)',
  ])('flags the computed read in %j', (source) => {
    expect(envReads(source).dynamic).toBe(true);
  });

  it('finds nothing in code that reads no environment', () => {
    expect(envReads('const environment = config.env.name;')).toEqual({ names: [], dynamic: false });
  });
});

describe('scriptEnvReads', () => {
  it('lists what the caller must set, not what the script or shell sets', () => {
    const script = [
      ': "${APP_URL:?set it}"',
      'IMAGE="${IMAGE:-app:latest}"',
      'TAG=$(git rev-parse HEAD)',
      'for f in a; do echo "$f $TAG $HOME $REGION"; done',
    ].join('\n');
    expect(scriptEnvReads(script)).toEqual(['APP_URL', 'IMAGE', 'REGION']);
  });
});
