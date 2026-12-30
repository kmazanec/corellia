/**
 * Regex-grade symbol scans across common languages: which names a file exports,
 * and where its top-level declarations start. An index, not a parse: both accept
 * false positives cheaply and never throw.
 */

const EXPORT_PATTERNS: readonly RegExp[] = [
  /^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm,
  /^export\s+\{([^}]*)\}/gm,
  /^(?:async\s+)?def\s+([A-Za-z_][\w]*)/gm,
  /^class\s+([A-Za-z_][\w]*)/gm,
  /^(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)/gm,
  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/gm,
];

/** The exported top-level names in `text`, at most `limit` of them. */
export function exportedSymbols(text: string, limit: number): string[] {
  const names = new Set<string>();
  for (const pattern of EXPORT_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const captured = match[1];
      if (captured === undefined) continue;
      for (const raw of captured.split(',')) {
        const name = raw.trim().split(/\s+as\s+/)[0]?.trim();
        if (name && /^[A-Za-z_$][\w$]*$/.test(name)) {
          names.add(name);
          if (names.size >= limit) return [...names];
        }
      }
    }
  }
  return [...names];
}

/**
 * Declarations that open at column 0, exported or not. Each pattern's one group
 * is the name; a test block's title stands in for a name.
 */
const DECLARATION_PATTERNS: readonly RegExp[] = [
  // TypeScript / JavaScript
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/,
  /^(?:describe|it|test)(?:\.\w+)*\(\s*['"`]([^'"`]+)/,
  // Python, Ruby
  /^(?:async\s+)?def\s+([A-Za-z_][\w.]*[?!]?)/,
  /^module\s+([A-Z][\w:]*)/,
  // Rust
  /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+)*(?:fn|struct|enum|trait|impl(?:<[^>]*>)?|mod|type)\s+([A-Za-z_][\w]*)/,
  // Go
  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/,
  // Java, C#, Kotlin, PHP
  /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|data)\s+)+(?:class|interface|enum|record|struct|object|function)\s+([A-Za-z_][\w]*)/,
];

/** The name declared by a line that opens a top-level declaration, else undefined. */
export function declaredName(line: string): string | undefined {
  if (line.length === 0 || line[0] === ' ' || line[0] === '\t') return undefined;
  for (const pattern of DECLARATION_PATTERNS) {
    const name = pattern.exec(line)?.[1];
    if (name !== undefined) return name;
  }
  return undefined;
}
