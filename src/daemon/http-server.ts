/**
 * Front-door HTTP server: the three-route webhook surface for the daemon.
 *
 * Routes (ADR-026):
 *   POST /intents           — commission a new intent: a CommissionInput, or
 *                             `{ issue: "<slug>" }` for one in docs/issues/
 *   POST /intents/:id/answer — answer a parked intent: `{ answer, by? }`, where
 *                             `by` names the person, for the record
 *   GET  /status            — project FrontDoorStatus
 *
 * Auth: every request must carry a Bearer token matching FRONT_DOOR_TOKEN.
 * Missing or wrong token → 401; no state change on auth failure.
 *
 * Built on node:http (zero runtime deps beyond pg). TLS is owned by the
 * host's reverse proxy; this process binds plain HTTP.
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { Listener } from '../listener/listener.js';
import type { CommissionInput, FrontDoorStatus } from '../contract/brief.js';
import { optionalChecksProblem } from '../library/commission-checks.js';
import { declaredScriptsProblem } from '../library/declared-scripts.js';
import { commissionIssueForm, isIssueForm } from './issue-intake.js';
import { externalNeedsProblem } from '../library/external-needs.js';
import { isValidBudget } from './budget-input.js';

// ── JSON body reader ────────────────────────────────────────────────────────

/**
 * Buffer the full request body and parse it as JSON. Rejects on parse failure
 * or if the body exceeds MAX_BODY_BYTES (defence against payload floods).
 */
const MAX_BODY_BYTES = 1 * 1024 * 1024; // 1 MiB

/** The longest name `by` may give an answer. */
const MAX_NAME_LENGTH = 200;

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let received = 0;

    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });

    req.on('error', reject);
  });
}

// ── Response helpers ─────────────────────────────────────────────────────────

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

// ── CommissionInput validation ────────────────────────────────────────────────

/**
 * Validate that `v` is a string[].
 */
function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((item) => typeof item === 'string');
}

/**
 * Validate a raw body object as a CommissionInput. Returns an error message
 * string if invalid, or null if valid.
 */
function validateCommissionInput(body: Record<string, unknown>): string | null {
  if (!isStringArray(body['scope'])) {
    return 'Invalid CommissionInput: "scope" must be a string[]';
  }
  if (!isValidBudget(body['budget'])) {
    return 'Invalid CommissionInput: "budget" must be an object with finite numeric fields: attempts, tokens, toolCalls, wallClockMs';
  }
  if (body['rootType'] !== undefined) {
    return 'Invalid CommissionInput: "rootType" is set by the factory, not by a caller';
  }
  if (body['declaredScripts'] !== undefined) {
    const problem = declaredScriptsProblem(body['declaredScripts']);
    if (problem !== null) return `Invalid CommissionInput: ${problem}`;
  }
  if (body['external'] !== undefined) {
    const problem = externalNeedsProblem(body['external']);
    if (problem !== null) return `Invalid CommissionInput: ${problem}`;
  }
  const captures = body['declaredCaptures'];
  if (captures !== undefined && (captures === null || typeof captures !== 'object' || Array.isArray(captures))) {
    return 'Invalid CommissionInput: "declaredCaptures" must be an object of name → capture';
  }
  if (body['optionalChecks'] !== undefined) {
    const problem = optionalChecksProblem(body['optionalChecks'], body);
    if (problem !== null) return `Invalid CommissionInput: ${problem}`;
  }
  if (body['greenfield'] !== undefined && typeof body['greenfield'] !== 'boolean') {
    return 'Invalid CommissionInput: "greenfield" must be a boolean';
  }
  return null;
}

// ── Auth helper ──────────────────────────────────────────────────────────────

/**
 * Return true when the request carries a Bearer token that matches `token`.
 * Constant-time string comparison is unnecessary here (single-operator v1),
 * but we reject on exact match only — no partial.
 */
function isAuthorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers['authorization'];
  if (typeof header !== 'string') return false;
  const parts = header.split(' ');
  return parts[0] === 'Bearer' && parts[1] === token;
}

// ── Route matching ────────────────────────────────────────────────────────────

interface ParsedRoute {
  method: string;
  path: string;
  intentId: string | undefined;
  isAnswer: boolean;
}

function parseRoute(req: IncomingMessage): ParsedRoute {
  const method = req.method ?? '';
  const url = req.url ?? '/';
  // Strip query string
  const path = url.split('?')[0] ?? '/';

  // POST /intents/:id/answer
  const answerMatch = /^\/intents\/([^/]+)\/answer$/.exec(path);
  if (answerMatch) {
    return { method, path, intentId: answerMatch[1], isAnswer: true };
  }

  // POST /intents  or  GET /status
  return { method, path, intentId: undefined, isAnswer: false };
}

// ── FrontDoorStatus projection ────────────────────────────────────────────────

/**
 * Map listener.status() to the FrontDoorStatus contract shape.
 *
 * The listener's parked entries carry `id` (not `intentId`) — adapter maps here
 * rather than changing the listener's internal naming.
 */
function projectStatus(listener: Listener): FrontDoorStatus {
  const s = listener.status();
  const status: FrontDoorStatus = {
    running: s.running,
    queued: s.queued,
    parked: s.parked.map((p) => ({
      intentId: p.id,
      question: p.question,
      deadline: p.deadline,
    })),
  };
  // Include parkedImprovement only when non-empty so the payload stays terse
  // for product-only setups (ADR-027: visible in GET /status per AC 4).
  if (s.parkedImprovement.length > 0) {
    status.parkedImprovement = s.parkedImprovement;
  }
  // Surface the USD envelope's consumed/remaining when an envelope is configured.
  if (s.improvementEnvelope !== undefined) {
    status.improvementEnvelope = s.improvementEnvelope;
  }
  return status;
}

// ── FrontDoorServer ───────────────────────────────────────────────────────────

export interface FrontDoorServerOptions {
  listener: Listener;
  /** Bearer token from FRONT_DOOR_TOKEN env. Required. */
  token: string;
  /** The repo whose docs/issues/ the issue form reads. Without it, that form is refused. */
  repoRoot?: string;
  /** TCP port. Pass 0 for an ephemeral port (useful in tests). */
  port?: number;
  /** Hostname to bind (default: '0.0.0.0'). */
  host?: string;
}

export class FrontDoorServer {
  readonly #listener: Listener;
  readonly #token: string;
  readonly #repoRoot: string | undefined;
  readonly #server: Server;

  constructor(opts: FrontDoorServerOptions) {
    this.#listener = opts.listener;
    this.#token = opts.token;
    this.#repoRoot = opts.repoRoot;
    this.#server = createServer((req, res) => void this.#handle(req, res));
  }

  /** Start listening. Resolves once the server is bound and ready. */
  listen(port = 0, host = '0.0.0.0'): Promise<void> {
    return new Promise((resolve) => {
      this.#server.listen(port, host, () => resolve());
    });
  }

  /**
   * The bound port (useful when listening on 0 to discover the ephemeral port).
   * Only valid after listen() resolves.
   */
  get port(): number {
    const addr = this.#server.address();
    if (addr === null || typeof addr === 'string') return 0;
    return addr.port;
  }

  /** Stop accepting new connections. Existing connections finish first. */
  close(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  // ── Request dispatch ────────────────────────────────────────────────────────

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Auth gate: every route requires a valid bearer token.
    if (!isAuthorized(req, this.#token)) {
      sendError(res, 401, 'Unauthorized');
      return;
    }

    const route = parseRoute(req);

    // GET /status
    if (route.method === 'GET' && route.path === '/status') {
      sendJson(res, 200, projectStatus(this.#listener));
      return;
    }

    // POST /intents
    if (route.method === 'POST' && route.path === '/intents') {
      let body: unknown;
      try {
        body = await readJson(req);
      } catch (err) {
        sendError(res, 400, err instanceof Error ? err.message : 'Bad request');
        return;
      }

      if (isIssueForm(body)) {
        const commissioned = await commissionIssueForm(body, this.#repoRoot);
        if (commissioned.ok) this.#accept(commissioned.input, res);
        else sendError(res, 422, commissioned.message);
        return;
      }

      // Shape guard — we need at least id + title + spec + scope + budget,
      // with scope as a string[] and budget as a valid finite-numeric Budget.
      if (
        body === null ||
        typeof body !== 'object' ||
        !('id' in body) ||
        !('title' in body) ||
        !('spec' in body) ||
        !('scope' in body) ||
        !('budget' in body)
      ) {
        sendError(res, 422, 'Missing required CommissionInput fields');
        return;
      }

      const bodyObj = body as Record<string, unknown>;
      const validationError = validateCommissionInput(bodyObj);
      if (validationError !== null) {
        sendError(res, 422, validationError);
        return;
      }

      this.#accept(body as CommissionInput, res);
      return;
    }

    // POST /intents/:id/answer
    if (route.method === 'POST' && route.isAnswer && route.intentId !== undefined) {
      const { intentId } = route;
      let body: unknown;
      try {
        body = await readJson(req);
      } catch (err) {
        sendError(res, 400, err instanceof Error ? err.message : 'Bad request');
        return;
      }

      if (
        body === null ||
        typeof body !== 'object' ||
        !('answer' in body) ||
        typeof (body as Record<string, unknown>)['answer'] !== 'string'
      ) {
        sendError(res, 422, 'Missing required field: answer (string)');
        return;
      }

      const { answer: humanAnswer, by } = body as { answer: string; by?: unknown };
      if (by !== undefined && (typeof by !== 'string' || by.trim() === '' || by.length > MAX_NAME_LENGTH)) {
        sendError(res, 422, `Invalid field: by must be a name of at most ${MAX_NAME_LENGTH} characters`);
        return;
      }

      // Validate the intent is parked by checking status() before calling answer().
      // answer() returns a rejected Promise on unknown id; we gate on status first
      // so we can fire-and-forget the resume run and respond immediately.
      const currentStatus = this.#listener.status();
      const isParked = currentStatus.parked.some((p) => p.id === intentId);
      if (!isParked) {
        sendError(res, 404, `No parked intent with id "${intentId}"`);
        return;
      }

      // Intent is parked — call answer() and fire-and-forget the resumed run.
      this.#listener.answer(intentId, humanAnswer, by).then(
        () => {},
        () => {},
      );

      sendJson(res, 202, { intentId, status: 'resumed' });
      return;
    }

    // No route matched
    sendError(res, 404, 'Not found');
  }

  /**
   * Commission `input` and answer with its id at once; the tree runs in the
   * background and its outcome, or its error, is read from /status and the log.
   */
  #accept(input: CommissionInput, res: ServerResponse): void {
    this.#listener.commission(input).then(
      () => {},
      () => {},
    );
    sendJson(res, 202, { id: input.id });
  }
}
