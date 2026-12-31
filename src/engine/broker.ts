/**
 * The single mediator for every tool call. One instance per tree, bound to
 * that tree's sandbox root. `execute` checks the goal-type's exact grant via
 * the GRANT_TOOL_MAP, checks write paths against the goal's scope, appends a
 * tool-call event (ran or refused), then dispatches to the matching ToolImpl.
 *
 * Refusal is data, never a throw: ungranted and out-of-scope calls return
 * `ok: false` with a stated reason, and execution continues.
 */

import type { Goal } from '../contract/goal.js';
import type { ToolCall, ToolDef, ToolImpl, ToolResult } from '../contract/tool.js';
import { GRANT_TOOL_MAP } from '../contract/tool.js';
import type { EventStore } from '../contract/events.js';
import type { Registry } from '../contract/goal-type.js';
import { locateForWrite } from '../library/worktree-path.js';
import { resolveScopedMutation, isInScope } from './tools.js';
import { summarizeToolArgs } from './tool-call-summary.js';

/** Tools whose `path` argument names the file they write or remove. */
const PATH_WRITING_TOOLS: ReadonlySet<string> = new Set(['write_file', 'delete_file', 'fetch_resource']);

/** The documents the issue tools keep in step with the issue file itself. */
const BACKLOG_DOCUMENTS = ['docs/issues/index.md', 'docs/log.md'];

/**
 * Options for constructing a Broker. The dispatch table is injectable so
 * additional tool impls (e.g. run_script) can be registered at assembly
 * without modifying this file.
 */
export interface BrokerOptions {
  /** The tree's sandbox root; paths for write_file are validated against it. */
  root: string;
  /** Goal-type registry for resolving the calling goal's grants. */
  registry: Registry;
  /** Event store for appending tool-call events. */
  store: EventStore;
  /** The injectable dispatch table of tool implementations. */
  tools: ToolImpl[];
}

/**
 * The ToolBroker implementation. One instance per tree. The dispatch table is
 * supplied at construction; the broker never reaches beyond it.
 */
export class Broker {
  readonly #root: string;
  readonly #registry: Registry;
  readonly #store: EventStore;
  readonly #tools: Map<string, ToolImpl>;

  constructor(options: BrokerOptions) {
    this.#root = options.root;
    this.#registry = options.registry;
    this.#store = options.store;
    this.#tools = new Map(options.tools.map((t) => [t.def.name, t]));
  }

  /**
   * Mediate one tool call for a goal: grant-check → scope-check (write_file
   * and file_issue) → append event → dispatch. Returns a refusal result for any
   * enforcement failure rather than throwing.
   */
  async execute(goal: Goal, call: ToolCall): Promise<ToolResult> {
    // 1. Resolve the goal-type's grants.
    let goalType;
    try {
      goalType = this.#registry.get(goal.type);
    } catch {
      return this.#refuse(goal, call, `unknown goal type "${goal.type}"`);
    }

    // 2. Grant check: the goal-type's grants must include at least one of the
    //    GRANT_TOOL_MAP entries for the requested tool.
    const requiredGrants = GRANT_TOOL_MAP[call.name as keyof typeof GRANT_TOOL_MAP];
    if (requiredGrants === undefined) {
      // Tool name not in the map — unknown tool.
      return this.#refuse(goal, call, `unknown tool "${call.name}"`);
    }

    const granted = requiredGrants.some((g) => goalType.grants.includes(g));
    if (!granted) {
      const needed = requiredGrants.join(' or ');
      return this.#refuse(goal, call, `not granted: ${needed}`);
    }

    // 3. For the tools that write to a `path` argument, and the issue tools: check
    //    sandbox containment and goal scope before touching the event log. An
    //    out-of-scope mutation is logged as 'refused' with a reason — not as 'ran' —
    //    so the audit trail is honest.
    if (PATH_WRITING_TOOLS.has(call.name)) {
      const rawPath = typeof call.args['path'] === 'string' ? call.args['path'] : '';
      if (rawPath.length === 0) {
        return this.#refuse(goal, call, `${call.name}: path must be a non-empty string`);
      }
      const target = resolveScopedMutation(this.#root, rawPath, goal.scope, call.name);
      if (!target.ok) return this.#refuse(goal, call, target.output);
    }

    // file_issue and update_issue derive their write path from the slug argument:
    // docs/issues/<slug>.md. The broker validates the derived path against the
    // goal's scope to enforce the docs/issues/ prefix boundary (ADR-034).
    if (call.name === 'file_issue' || call.name === 'update_issue') {
      const slug = typeof call.args['slug'] === 'string' ? call.args['slug'] : '';
      if (slug.length === 0) {
        return this.#refuse(goal, call, `${call.name}: "slug" must be a non-empty string`);
      }
      const issuePath = `docs/issues/${slug}.md`;
      for (const path of [issuePath, ...BACKLOG_DOCUMENTS]) {
        const located = locateForWrite(this.#root, path);
        if (!located.ok) return this.#refuse(goal, call, `${call.name}: ${located.reason}`);
      }
      if (!isInScope(issuePath, goal.scope)) {
        return this.#refuse(goal, call, `${call.name}: path "${issuePath}" is outside the goal's declared scope`);
      }
    }

    // 4. Look up the implementation.
    const impl = this.#tools.get(call.name);
    if (impl === undefined) {
      return this.#refuse(goal, call, `tool "${call.name}" is not registered in this broker`);
    }

    // 5. Dispatch, then append ONE tool-call event carrying the true outcome.
    // The broker is the single logger for dispatched calls; the step-loop router
    // logs only its own pre-broker cases (the note tool, duplicate-read refusals).
    const outcome = await impl.execute(goal, call.args);
    const summary = summarizeToolArgs(call.args);
    await this.#store.append({
      type: 'tool-call',
      at: Date.now(),
      goalId: goal.id,
      tool: call.name,
      callId: call.id,
      outcome: outcome.ok ? 'ran' : 'refused',
      ...(outcome.ok ? {} : { reason: outcome.output }),
      ...(summary !== undefined ? { args: summary } : {}),
      ...(outcome.usage !== undefined ? { usage: outcome.usage } : {}),
    });
    return {
      callId: call.id,
      ok: outcome.ok,
      output: outcome.output,
      ...(outcome.usage !== undefined ? { usage: outcome.usage } : {}),
    };
  }

  /**
   * Expose the ToolDef for every registered tool implementation.
   * Used by the engine's deriveToolDefs to obtain real parameter schemas
   * instead of synthesizing empty ones.
   */
  defs(): ToolDef[] {
    return Array.from(this.#tools.values()).map((impl) => impl.def);
  }

  /** Append a refusal event and return a refusal ToolResult. */
  async #refuse(goal: Goal, call: ToolCall, reason: string): Promise<ToolResult> {
    const summary = summarizeToolArgs(call.args);
    await this.#store.append({
      type: 'tool-call',
      at: Date.now(),
      goalId: goal.id,
      tool: call.name,
      callId: call.id,
      outcome: 'refused',
      reason,
      ...(summary !== undefined ? { args: summary } : {}),
    });
    return { callId: call.id, ok: false, output: reason };
  }
}
