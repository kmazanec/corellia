/**
 * Content handling for the research-family web tools: deciding how to treat a
 * response by its Content-Type, and turning a body into readable text. HTML is
 * stripped to prose, text and JSON/XML pass through, and binaries are refused (a
 * binary file the product needs goes through `fetch_resource`). This is a
 * deliberately small, dependency-free extractor: enough to give the model prose
 * to cite, not a full DOM renderer.
 */

export type ContentDecision =
  | { kind: 'html' }
  | { kind: 'text' }
  | { kind: 'refuse'; reason: string };

/**
 * Decide how to handle a response by its Content-Type: extract text from HTML,
 * pass text/JSON/XML through, and refuse binaries. A missing Content-Type is
 * treated as text — the size cap still bounds it.
 */
export function classifyContentType(contentType: string | null): ContentDecision {
  if (contentType === null || contentType.trim().length === 0) return { kind: 'text' };
  const type = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (type === 'text/html' || type === 'application/xhtml+xml') return { kind: 'html' };
  if (type.startsWith('text/')) return { kind: 'text' };
  if (
    type === 'application/json' ||
    type === 'application/xml' ||
    type.endsWith('+json') ||
    type.endsWith('+xml')
  ) {
    return { kind: 'text' };
  }
  return {
    kind: 'refuse',
    reason:
      `refusing binary/unsupported content type "${type}" — this tool returns readable text only`,
  };
}

/** The readable text of a body: a pure function of its bytes and declared type. */
export function readableText(bytes: Uint8Array, contentType: string | null): string {
  const text = decodeBody(bytes, contentType);
  return classifyContentType(contentType).kind === 'html' ? extractText(text) : text;
}

/** Decode by the charset the response names, falling back to UTF-8. */
function decodeBody(bytes: Uint8Array, contentType: string | null): string {
  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType ?? '')?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/**
 * Strip HTML to readable text: drop comments, scripts and styles, turn block-level
 * tags into newlines, remove all other tags, decode the common entities, and
 * collapse runs of blank lines.
 */
export function extractText(html: string): string {
  // Decode the handful of entities that matter for readable prose.
  const s = decodeEntities(withoutTags(html));
  // Collapse whitespace: trim each line, drop runs of blank lines.
  const lines = s.split('\n').map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim());
  const out: string[] = [];
  let blank = false;
  for (const line of lines) {
    if (line.length === 0) {
      if (!blank) out.push('');
      blank = true;
    } else {
      out.push(line);
      blank = false;
    }
  }
  return out.join('\n').trim();
}

/** Elements whose content is not for reading. */
const UNREAD = new Set(['script', 'style', 'noscript']);
/** Tags at which a line ends, so that text does not run together. */
const LINE_END = /^<(?:\/(?:p|div|section|article|header|footer|li|ul|ol|tr|table|h[1-6]|blockquote)|br|hr)\b/i;

/**
 * The text between the tags, in one pass over the page. Each search for an end
 * starts where the last one stopped, and an end that is nowhere ahead is not
 * searched for twice, so a page cannot make this take longer than its size does.
 */
function withoutTags(html: string): string {
  const text: string[] = [];
  const absent = new Set<string>();
  /** The place just after the next `end`, in any letter case, or -1. */
  const after = (end: string, from: number): number => {
    if (absent.has(end)) return -1;
    const search = new RegExp(end, 'gi');
    search.lastIndex = from;
    if (search.test(html)) return search.lastIndex;
    absent.add(end);
    return -1;
  };

  let at = 0;
  for (let open = html.indexOf('<'); open !== -1; open = html.indexOf('<', at)) {
    text.push(html.slice(at, open));
    const tagEnd = after('>', open);
    if (tagEnd === -1) {
      at = open;
      break;
    }
    const tag = html.slice(open, Math.min(tagEnd, open + 20));
    const name = /^<([a-z]+)\b/i.exec(tag)?.[1]?.toLowerCase() ?? '';
    const contentEnd = tag.startsWith('<!--') ? after('-->', open + 4) : UNREAD.has(name) ? after(`</${name}\\s*>`, tagEnd) : -1;
    text.push(LINE_END.test(tag) ? '\n' : ' ');
    at = Math.max(tagEnd, contentEnd);
  }
  text.push(html.slice(at));
  return text.join('');
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) => safeFromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => safeFromCodePoint(parseInt(code, 16)));
}

function safeFromCodePoint(code: number): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}
