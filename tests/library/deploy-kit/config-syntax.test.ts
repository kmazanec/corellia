import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../../src/library/deploy-kit/config-syntax.js';

describe('parseConfig — TOML', () => {
  it('reads tables, arrays of tables, and every value form', () => {
    const source = [
      'app = "shop" # the name',
      "primary_region = 'ams'",
      '[build]',
      '  args = ["a", "b",',
      '    "c"]',
      '[env]',
      'PORT = "8080"',
      'site.url = "https://x#y"',
      '[[services]]',
      'internal_port = 8_080',
      'force_https = true',
      '[[services.checks]]',
      'path = "/healthz"',
      '[[services]]',
      'limits = { soft = 1.5, hard = 2 }',
      'started = 2026-01-02T03:04:05Z',
    ].join('\n');
    expect(parseConfig('fly.toml', source)).toEqual({
      app: 'shop',
      primary_region: 'ams',
      build: { args: ['a', 'b', 'c'] },
      env: { PORT: '8080', site: { url: 'https://x#y' } },
      services: [
        { internal_port: 8080, force_https: true, checks: [{ path: '/healthz' }] },
        { limits: { soft: 1.5, hard: 2 }, started: '2026-01-02T03:04:05Z' },
      ],
    });
  });

  it.each([
    ['a = ', 1],
    ['a = 1\na = 2', 2],
    ['a = "x', 1],
    ['a = 1 b = 2', 1],
    ['[t]\nx = 1\n[t]', 3],
    ['a = nope', 1],
    ['ok = 1\n[t\nx = 1', 2],
  ])('rejects %j at its line', (source, line) => {
    expect(() => parseConfig('x.toml', source)).toThrow(new RegExp(`line ${line}`));
  });
});

describe('parseConfig — YAML', () => {
  it('reads the block, flow, and scalar forms provider configs use', () => {
    const source = [
      'services:',
      '- type: web # inline comment',
      '  url: https://x.example/#top',
      '  ports: [80, "443:443"]',
      '  limits: { cpu: 1, mem: 2g }',
      '  run: |',
      '    npm ci',
      '    npm start',
      '  empty:',
      "- 'quoted: key': yes",
      'list:',
      '  - - a',
      '    - b',
    ].join('\n');
    expect(parseConfig('x.yaml', source)).toEqual({
      services: [
        {
          type: 'web',
          url: 'https://x.example/#top',
          ports: ['80', '443:443'],
          limits: { cpu: '1', mem: '2g' },
          run: 'npm ci\nnpm start',
          empty: null,
        },
        { 'quoted: key': 'yes' },
      ],
      list: [['a', 'b']],
    });
  });

  it('reads several documents', () => {
    expect(parseConfig('x.yml', 'kind: A\n---\nkind: B\n')).toEqual([{ kind: 'A' }, { kind: 'B' }]);
  });

  it.each([
    ['a: 1\na: 2', 2],
    ['a:\n\tb: 1', 2],
    ['a: 1\n  b: 2', 2],
    ['a: [1, 2', 1],
    ['a: &x 1', 1],
    ['a: *x', 1],
    ['a: b: c', 1],
    ['a: 1\njust text', 2],
    ['a: "x', 1],
  ])('rejects %j at its line', (source, line) => {
    expect(() => parseConfig('x.yaml', source)).toThrow(new RegExp(`line ${line}`));
  });
});

describe('parseConfig — JSON', () => {
  it('reports a position and never the text there', () => {
    expect(parseConfig('x.json', '{"a": 1}')).toEqual({ a: 1 });
    expect(() => parseConfig('x.json', '{\n"token": hunter2\n}')).toThrow(/^not valid JSON( at line \d+)?$/);
    expect(() => parseConfig('x.json', '{}')).toThrow(/empty/);
  });
});
