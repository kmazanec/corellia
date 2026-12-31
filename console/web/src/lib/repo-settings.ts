/**
 * The form of a repo's settings: what its fields start as, the change they add
 * up to, and what is wrong with them. A script or capture list is sent whole,
 * because the control plane replaces it whole.
 */

import type { RegisteredRepo, RepoChange } from '../api/repos';
import { parseDollars, typed } from './money';

const CEILING_MAX_USD = 1000;
const TIMEOUT_MAX_SECONDS = 30 * 60;

export interface ScriptRow {
  key: number;
  name: string;
  entry: string;
}

/** The ways to capture evidence, by what a person has to fill in for each. */
export const CAPTURE_SHAPES = {
  document: 'A document a script renders',
  'page-by-script': 'A page a script serves and photographs',
  'page-served': 'A page a script serves; the factory photographs it',
  'page-static': 'A page of static files; the factory photographs it',
  endpoint: "An endpoint's response",
} as const;
type CaptureShape = keyof typeof CAPTURE_SHAPES;

export const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'] as const;
type Method = (typeof METHODS)[number];

/** Every field any shape uses, so that changing the shape keeps what was typed. */
export interface CaptureRow {
  key: number;
  name: string;
  shape: CaptureShape;
  script: string;
  file: string;
  staticDir: string;
  port: string;
  method: Method;
  path: string;
  outputPath: string;
  waitSeconds: string;
  timeoutSeconds: string;
}

export interface RepoDraft {
  /** Blank to follow the default branch on GitHub. */
  branch: string;
  /** Blank for the factory's default. */
  ceiling: string;
  followPullRequests: boolean;
  scripts: ScriptRow[];
  captures: CaptureRow[];
}

/** The settings the form has fields for. */
type Settings = { [K in keyof RepoChange]-?: Exclude<RepoChange[K], undefined> };
type Capture = Settings['declaredCaptures'][string];

export const NEW_CAPTURE: Omit<CaptureRow, 'key'> = {
  name: '',
  shape: 'document',
  script: '',
  file: '',
  staticDir: '',
  port: '',
  method: 'GET',
  path: '/',
  outputPath: '',
  waitSeconds: '',
  timeoutSeconds: '',
};

/** Which fields a shape fills in, beyond the name, the output path, and the time limit it always has. */
export const CAPTURE_FIELDS: Record<CaptureShape, readonly ('script' | 'file' | 'staticDir' | 'port' | 'method' | 'path' | 'waitSeconds')[]> = {
  document: ['script', 'file'],
  'page-by-script': ['script', 'port', 'path', 'waitSeconds'],
  'page-served': ['script', 'port', 'path', 'waitSeconds'],
  'page-static': ['staticDir', 'path', 'waitSeconds'],
  endpoint: ['script', 'port', 'method', 'path'],
};

export function draftOf(repo: RegisteredRepo): RepoDraft {
  return {
    branch: repo.defaultBranchPinned ? repo.defaultBranch : '',
    ceiling: typed(repo.ceilingUsd),
    followPullRequests: repo.followPullRequests,
    scripts: Object.entries(repo.declaredScripts).map(([name, entry], i) => ({ key: i + 1, name, entry })),
    captures: Object.entries(repo.declaredCaptures).map(([name, capture], i) => ({ ...NEW_CAPTURE, ...fieldsOf(capture), key: i + 1, name })),
  };
}

function fieldsOf(capture: Capture): Partial<CaptureRow> {
  const shared = { outputPath: capture.outputPath, timeoutSeconds: seconds(capture.timeoutMs) };
  switch (capture.kind) {
    case 'render-document':
      return { ...shared, shape: 'document', script: capture.renderScript, file: capture.file };
    case 'drive-endpoint':
      return { ...shared, shape: 'endpoint', script: capture.startScript, port: String(capture.port), method: capture.method, path: capture.path };
    case 'screenshot-ui':
      return {
        ...shared,
        shape: capture.screenshotMode !== 'built-in' ? 'page-by-script' : capture.startScript === undefined ? 'page-static' : 'page-served',
        script: capture.startScript ?? '',
        staticDir: capture.staticDir ?? '',
        port: capture.port === undefined ? '' : String(capture.port),
        path: capture.route,
        waitSeconds: seconds(capture.waitForMs),
      };
  }
}

/** What is wrong, by the field it is wrong in: see {@link fieldId}. */
export type FieldErrors = Record<string, string>;

export const fieldId = (list: 'script' | 'capture', key: number, field: string): string => `${list} ${key} ${field}`;

/**
 * The settings `draft` changes, leaving out those it leaves as they are, so that
 * saving one setting does not undo someone else's change to another.
 */
export function repoChange(repo: RegisteredRepo, draft: RepoDraft): { change: RepoChange } | { errors: FieldErrors } {
  const { settings, errors } = settingsOf(draft);
  if (Object.keys(errors).length > 0) return { errors };
  const before = settingsOf(draftOf(repo)).settings;
  const changed = Object.entries(settings).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(before[name as keyof Settings]));
  return { change: Object.fromEntries(changed) as RepoChange };
}

function settingsOf(draft: RepoDraft): { settings: Settings; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const ceilingUsd = ceiling(draft.ceiling, errors);
  const scripts = draft.scripts.filter((row) => row.name.trim() !== '' || row.entry.trim() !== '');
  const captures = draft.captures.filter((row) => Object.entries(NEW_CAPTURE).some(([field, blank]) => row[field as keyof CaptureRow] !== blank));
  requireNames('script', scripts, errors);
  requireNames('capture', captures, errors);
  const scriptNames = new Set(scripts.map((row) => row.name.trim()));
  return {
    errors,
    settings: {
      defaultBranch: draft.branch.trim() || null,
      ceilingUsd,
      followPullRequests: draft.followPullRequests,
      declaredScripts: Object.fromEntries(scripts.map((row) => [row.name.trim(), required(row.entry, fieldId('script', row.key, 'entry'), errors)])),
      declaredCaptures: Object.fromEntries(captures.map((row) => [row.name.trim(), captureOf(row, scriptNames, errors)])),
    },
  };
}

function ceiling(text: string, errors: FieldErrors): number | null {
  if (text.trim() === '') return null;
  const amount = parseDollars(text, { max: CEILING_MAX_USD, zero: false });
  if ('usd' in amount) return amount.usd;
  errors['ceiling'] = amount.error;
  return null;
}

/** Names are what the sets are kept by, so a repeated one would silently drop the other. */
function requireNames(list: 'script' | 'capture', rows: { key: number; name: string }[], errors: FieldErrors): void {
  const taken = new Set<string>();
  for (const { key, name } of rows) {
    const trimmed = name.trim();
    if (trimmed === '') errors[fieldId(list, key, 'name')] = `Name this ${list}.`;
    if (trimmed !== '' && taken.has(trimmed)) errors[fieldId(list, key, 'name')] = `Another ${list} is called ${trimmed}.`;
    taken.add(trimmed);
  }
}

function captureOf(row: CaptureRow, scriptNames: ReadonlySet<string>, errors: FieldErrors): Capture {
  const at = (field: string) => fieldId('capture', row.key, field);
  const script = () => {
    const name = required(row.script, at('script'), errors);
    if (name !== '' && !scriptNames.has(name)) errors[at('script')] = `No script above is called ${name}.`;
    return name;
  };
  const text = (field: 'file' | 'path' | 'outputPath') => required(row[field], at(field), errors);
  const optional = <K extends string, V>(name: K, value: V | undefined) => (value === undefined ? {} : ({ [name]: value } as Record<K, V>));
  const timeout = optional('timeoutMs', milliseconds(row.timeoutSeconds, { field: at('timeoutSeconds'), zero: false }, errors));

  switch (row.shape) {
    case 'document':
      return { kind: 'render-document', file: text('file'), renderScript: script(), outputPath: text('outputPath'), ...timeout };
    case 'endpoint':
      return { kind: 'drive-endpoint', startScript: script(), port: portOf(row.port, at('port'), errors), method: row.method, path: text('path'), outputPath: text('outputPath'), ...timeout };
    default: {
      const page = { route: text('path'), outputPath: text('outputPath'), ...optional('waitForMs', milliseconds(row.waitSeconds, { field: at('waitSeconds'), zero: true }, errors)), ...timeout };
      if (row.shape === 'page-static') return { kind: 'screenshot-ui', screenshotMode: 'built-in', ...optional('staticDir', row.staticDir.trim() || undefined), ...page };
      const screenshotMode = row.shape === 'page-served' ? 'built-in' : 'script';
      return { kind: 'screenshot-ui', screenshotMode, startScript: script(), port: portOf(row.port, at('port'), errors), ...page };
    }
  }
}

function required(text: string, field: string, errors: FieldErrors): string {
  const trimmed = text.trim();
  if (trimmed === '') errors[field] = 'Fill this in.';
  return trimmed;
}

function portOf(text: string, field: string, errors: FieldErrors): number {
  const port = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  if (port < 1 || port > 65_535) errors[field] = 'A port is a number from 1 to 65535.';
  return port;
}

function milliseconds(text: string, { field, zero }: { field: string; zero: boolean }, errors: FieldErrors): number | undefined {
  if (text.trim() === '') return undefined;
  const value = Number(text);
  if (!((zero ? value >= 0 : value > 0) && value <= TIMEOUT_MAX_SECONDS)) errors[field] = `A number of seconds, up to ${TIMEOUT_MAX_SECONDS}.`;
  return Math.round(value * 1000);
}

const seconds = (ms: number | undefined): string => (ms === undefined ? '' : String(ms / 1000));
