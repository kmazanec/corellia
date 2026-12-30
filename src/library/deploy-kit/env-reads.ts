/**
 * Find the environment variables source code reads, by text pattern. Heuristic
 * and over-inclusive like the import scanner (ADR-020): a match in a comment
 * costs one extra checklist line, a missed read costs a failed deploy.
 */

export interface EnvReads {
  /** Variables read by a literal name. */
  names: string[];
  /** True when the code also reads the environment by a computed name, or whole. */
  dynamic: boolean;
}

const NAME = '([A-Za-z_]\\w*)';
const QUOTED = `["'\`]${NAME}["'\`]`;

/** Reads that name the variable. Each pattern captures the name. */
const NAMED_READS = [
  // process.env.X / process.env['X']; the same on import.meta and Bun
  `(?:process|import\\.meta|Bun)\\.env(?:\\?\\.|\\.)${NAME}`,
  `(?:process|import\\.meta|Bun)\\.env\\[\\s*${QUOTED}\\s*\\]`,
  // Python os.environ['X'], os.environ.get('X'); Ruby ENV['X'], ENV.fetch('X')
  `\\b(?:environ|ENV)\\[\\s*${QUOTED}\\s*\\]`,
  `\\b(?:environ\\.get|ENV\\.fetch)\\(\\s*${QUOTED}`,
  // getenv in Python, PHP, C, Java, Go; Go LookupEnv; Rust env::var; Deno.env.get
  `\\b(?:getenv|Getenv|LookupEnv|env::var(?:_os)?|env\\.get)\\(\\s*${QUOTED}`,
].map((source) => new RegExp(source, 'g'));

/** Reads whose variable cannot be named from the text. */
const DYNAMIC_READS = [
  /(?:process|Bun)\.env\[(?!\s*["'`][A-Za-z_]\w*["'`]\s*\])/,
  // The whole object passed or assigned, e.g. `load(process.env)`; a destructure is handled by name.
  /(?<!\}\s*=\s*)(?:process|Bun)\.env(?![\w?.[])/,
  /\b(?:environ|ENV)\[(?!\s*["'])/,
  /\b(?:environ\.get|ENV\.fetch|getenv|Getenv|LookupEnv|env::var(?:_os)?)\((?!\s*["'`)])/,
];

const DESTRUCTURED = /\{([^{}]*)\}\s*=\s*(?:process|Bun)\.env(?![\w.[])/g;

/** Set by the bundler rather than the operator. */
const BUNDLER_PROVIDED = new Set(['MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL']);

export function envReads(source: string): EnvReads {
  const names = new Set<string>();
  let dynamic = DYNAMIC_READS.some((pattern) => pattern.test(source));

  for (const pattern of NAMED_READS) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1]!;
      if (match[0].startsWith('import.meta') && BUNDLER_PROVIDED.has(name)) continue;
      names.add(name);
    }
  }
  for (const match of source.matchAll(DESTRUCTURED)) {
    for (const part of match[1]!.split(',').map((p) => p.trim()).filter(Boolean)) {
      if (part.startsWith('...')) dynamic = true;
      const name = /^([A-Za-z_]\w*)/.exec(part)?.[1];
      if (name !== undefined) names.add(name);
    }
  }
  return { names: [...names].sort(), dynamic };
}

/** Variables bash or the login shell provides. */
const SHELL_PROVIDED = new Set([
  'PATH', 'HOME', 'PWD', 'OLDPWD', 'USER', 'SHELL', 'TMPDIR', 'HOSTNAME', 'RANDOM', 'SECONDS',
  'LINENO', 'IFS', 'BASH_SOURCE', 'FUNCNAME', 'PIPESTATUS', 'EUID', 'UID',
]);

/**
 * The variables a bash script needs from its caller: every upper-case expansion
 * it does not assign itself. `X="${X:?…}"` both assigns and needs `X`.
 */
export function scriptEnvReads(script: string): string[] {
  const assigned = new Set([...script.matchAll(/(?:^|[;\s])([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!));
  const demanded = new Set([...script.matchAll(/\$\{([A-Z][A-Z0-9_]*):?[?-]/g)].map((m) => m[1]!));
  const expanded = new Set([...script.matchAll(/\$\{?([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]!));
  return [...expanded]
    .filter((name) => !SHELL_PROVIDED.has(name) && (demanded.has(name) || !assigned.has(name)))
    .sort();
}
