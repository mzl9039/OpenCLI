/**
 * Plugin lifecycle hooks: allows plugins to tap into opencli's execution lifecycle.
 *
 * Hooks use globalThis (like the command registry) to guarantee a single shared
 * instance across all module copies — critical when TS plugins are loaded via
 * npm link / peerDependency symlinks.
 *
 * Available hooks:
 *   onStartup        — fired once after all commands & plugins are discovered
 *   onBeforeExecute  — fired before every command execution
 *   onAfterExecute   — fired after every command execution (receives result)
 *
 * Hook failures are isolated and never block execution, with one opt-in
 * exception: an onBeforeExecute handler may throw an error carrying
 * `vetoExecution: true` to refuse the command (e.g. a local rate limiter or a
 * denylist). That error propagates to the caller unchanged and the command
 * does not run.
 */

import { log } from './logger.js';

export type HookName = 'onStartup' | 'onBeforeExecute' | 'onAfterExecute';

export interface HookContext {
  /** Command name: "site/name", "browser/<action>" (including nested actions), or "__startup__". */
  command: string;
  /** Site of the command (e.g. "xiaohongshu"); absent for startup. */
  site?: string;
  /** Declared access of the command ("read" | "write"), when known. */
  access?: string;
  /** Coerced and validated arguments */
  args: Record<string, unknown>;
  /** Epoch ms when command execution started. */
  startedAt?: number;
  /** Epoch ms when command execution finished. */
  finishedAt?: number;
  /** Error thrown by the command, if execution failed */
  error?: unknown;
  /** Plugins can attach arbitrary data here for cross-hook communication */
  [key: string]: unknown;
}

export type HookFn = (ctx: HookContext, result?: unknown) => void | Promise<void>;

// ── Singleton hook store (shared across module instances via globalThis) ──
declare global {
  // eslint-disable-next-line no-var
  var __opencli_hooks__: Map<HookName, HookFn[]> | undefined;
}
const _hooks: Map<HookName, HookFn[]> =
  globalThis.__opencli_hooks__ ??= new Map();

// ── Registration API (used by plugins) ─────────────────────────────────────

function addHook(name: HookName, fn: HookFn): void {
  const list = _hooks.get(name) ?? [];
  if (list.includes(fn)) return;
  list.push(fn);
  _hooks.set(name, list);
}

/** Register a hook that fires once after all plugins are discovered. */
export function onStartup(fn: HookFn): void {
  addHook('onStartup', fn);
}

/** Register a hook that fires before every command execution. */
export function onBeforeExecute(fn: HookFn): void {
  addHook('onBeforeExecute', fn);
}

/** Register a hook that fires after every command execution with the result. */
export function onAfterExecute(fn: HookFn): void {
  addHook('onAfterExecute', fn);
}

// ── Emit API (used internally by opencli core) ─────────────────────────────

/** True when an onBeforeExecute handler asked to refuse the command. */
export function isExecutionVeto(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { vetoExecution?: unknown }).vetoExecution === true;
}

/**
 * Trigger all registered handlers for a hook.
 * Each handler is wrapped in try/catch — a failing hook never blocks command execution,
 * except an onBeforeExecute veto (see isExecutionVeto), which is rethrown.
 */
export async function emitHook(name: HookName, ctx: HookContext, result?: unknown): Promise<void> {
  const handlers = _hooks.get(name);
  if (!handlers || handlers.length === 0) return;

  for (const fn of handlers) {
    try {
      await fn(ctx, result);
    } catch (err) {
      if (name === 'onBeforeExecute' && isExecutionVeto(err)) throw err;
      log.warn(`Hook ${name} handler failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/**
 * Remove all registered hooks. Intended for testing only.
 */
export function clearAllHooks(): void {
  _hooks.clear();
}
