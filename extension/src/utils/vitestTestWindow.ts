import { z } from 'zod'

import type { NodeNativeTestWindowPhase } from '../nodeTestNativeConstants'

/** Structured test identity observed synchronously from Vitest's worker state (`globalThis.__vitest_worker__.current`) at a live debugger pause. */
export type VitestTestWindow =
  | {
      kind: 'test'
      /** Enclosing `describe` titles followed by the active test title, matching Vitest's JSON report `ancestorTitles` + `title`. */
      titlePath: string[]
      /** Active test file path reported by Vitest, when available. */
      filepath?: string
    }
  | {
      kind: 'outside'
      /** Execution phase outside the cited test body (`outside`, `hook`, `beforeEach`, `afterEach`). */
      phase: NodeNativeTestWindowPhase
    }
  | {
      kind: 'absent'
      /** Why Vitest's worker state could not confirm the paused test identity. */
      reason: string
    }

const vitestTestWindowSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('test'),
    titlePath: z.array(z.string()).min(1),
    filepath: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('outside'),
    phase: z.enum(['outside', 'hook', 'beforeEach', 'afterEach']),
  }),
  z.object({
    kind: z.literal('absent'),
    reason: z.string().min(1),
  }),
])

/**
 * Read-only V8 expression evaluated over CDP (`Runtime.evaluate` with `returnByValue: true`) when a `vitest-node` test pauses at a declared stop.
 *
 * Why it exists: Vitest's `--testNamePattern` joins ancestor and test titles with a space (`3.x`/`4.x`) or ` > ` (`5.x`), so distinct title arrays such as `['cart', 'adds']` and `['cart adds']` compile to identical patterns, and shared helpers called by `beforeAll`/`beforeEach`/`afterEach`/`afterAll` pause at the same source line before or after the cited test body. Reading `globalThis.__vitest_worker__.current` synchronously at the pause distinguishes active test bodies (by exact structured `titlePath` and `filepath`) from hooks and colliding tests across Vitest 3, 4, and 5 (`forks`, `threads`, and `vmThreads`).
 * Used by {@link OwnedNodeTestRun.readVitestTestWindow}.
 */
export const VITEST_TEST_WINDOW_EXPRESSION = `(() => {
  const g = (() => {
    try {
      const resolved = Function('return globalThis')();
      return resolved && typeof resolved === 'object' ? resolved : globalThis;
    } catch { return globalThis; }
  })();
  const w = g && g.__vitest_worker__;
  if (!w || typeof w !== 'object') {
    return { kind: 'absent', reason: 'Vitest worker state (__vitest_worker__) is unavailable in this runtime context' };
  }
  const cur = w.current;
  if (!cur || typeof cur !== 'object') {
    return { kind: 'outside', phase: 'outside' };
  }
  const res = cur.result && typeof cur.result === 'object' ? cur.result : undefined;
  const hooks = res && res.hooks && typeof res.hooks === 'object' ? res.hooks : undefined;
  if (cur.type !== 'test') {
    const inAllHook = hooks && (hooks.beforeAll === 'run' || hooks.afterAll === 'run');
    if (inAllHook) return { kind: 'outside', phase: 'hook' };
    const hasRunningConcurrentChild =
      Array.isArray(cur.tasks) &&
      cur.tasks.some((t) => t && typeof t === 'object' && t.concurrent === true && t.result && t.result.state === 'run');
    if (cur.concurrent === true || hasRunningConcurrentChild) {
      return { kind: 'absent', reason: 'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity' };
    }
    return { kind: 'outside', phase: 'outside' };
  }
  // Walk the task chain first so concurrent tests/suites and cyclic/deep chains fail closed before any phase decision.
  const titles = [];
  const seen = new Set();
  for (let task = cur, depth = 0; task && typeof task === 'object'; task = task.suite, depth++) {
    if (depth >= 64 || seen.has(task)) {
      return { kind: 'absent', reason: 'Vitest task chain is cyclic or exceeds maximum nesting depth' };
    }
    seen.add(task);
    if (task.concurrent === true) {
      return { kind: 'absent', reason: 'Vitest worker state is shared across concurrent tests and cannot confirm the paused test identity' };
    }
    if (task.type === 'test') {
      if (typeof task.name !== 'string') {
        return { kind: 'absent', reason: 'Vitest current test task has no string name' };
      }
      titles.push(task.name);
    } else if (task.type === 'suite') {
      if (task === cur.file || typeof task.filepath === 'string') break;
      if (typeof task.name !== 'string') {
        return { kind: 'absent', reason: 'Vitest enclosing suite task has no string name' };
      }
      titles.push(task.name);
    } else {
      return { kind: 'absent', reason: 'Vitest task chain contains an unrecognized task type' };
    }
  }
  if (titles.length === 0) {
    return { kind: 'absent', reason: 'Vitest current test task produced an empty title path' };
  }
  const retryCount = res && typeof res.retryCount === 'number' ? res.retryCount : 0;
  const hasRepeatCount = Boolean(res && typeof res.repeatCount === 'number');
  const repeatCount = hasRepeatCount ? res.repeatCount : 0;
  if (hooks) {
    if (hooks.beforeEach === 'run') return { kind: 'outside', phase: 'beforeEach' };
    if (hooks.afterEach === 'run') {
      if (retryCount === 0 && repeatCount === 0) return { kind: 'outside', phase: 'afterEach' };
      return { kind: 'absent', reason: 'Vitest worker state cannot distinguish an active afterEach hook from a retried or repeated test body' };
    }
    if (hooks.beforeAll === 'run' || hooks.afterAll === 'run' || hooks.aroundEach === 'run') {
      return { kind: 'outside', phase: 'hook' };
    }
  }
  // Before runTest initializes result or onBeforeTryTask sets repeatCount (for example during beforeRun or Vitest 4/5 aroundEach setup), the test body has not entered yet.
  if (!res || !hasRepeatCount) {
    return { kind: 'outside', phase: 'hook' };
  }
  // Inside callTestHooks (onTestFinished / onTestFailed), Vitest replaces context.onTestFinished with a throwing guard.
  const ctx = cur.context && (typeof cur.context === 'object' || typeof cur.context === 'function') ? cur.context : undefined;
  const onTestFinishedFn = ctx ? ctx.onTestFinished : undefined;
  if (typeof onTestFinishedFn === 'function' && String(onTestFinishedFn).includes('Cannot call "onTestFinished" inside a test hook')) {
    return { kind: 'outside', phase: 'hook' };
  }
  const hasRepeats = typeof cur.repeats === 'number' && cur.repeats > 0;
  const isFirstAttempt = retryCount === 0 && repeatCount === 0;
  const stdCtxKeys = new Set(['task', 'skip', 'onTestFailed', 'onTestFinished', 'expect', '_local', 'annotate', 'signal', 'meta']);
  const hasCustomFixtures = Boolean(ctx && Object.keys(ctx).some((k) => !stdCtxKeys.has(k)));
  const hasBeforeEach = Boolean(hooks && hooks.beforeEach !== undefined);
  if (res.pending === true || res.state === 'skip') {
    return { kind: 'outside', phase: 'hook' };
  }
  if (isFirstAttempt && !hasRepeats) {
    if (hooks && (hooks.afterEach === 'pass' || hooks.afterEach === 'fail')) {
      return { kind: 'outside', phase: 'hook' };
    }
    if (res.state === 'pass') {
      return { kind: 'outside', phase: 'hook' };
    }
    if (res.state === 'fail') {
      if (hasBeforeEach || hasCustomFixtures) {
        return { kind: 'absent', reason: 'Vitest worker state cannot distinguish a failed soft assertion inside the test body from post-test beforeEach or fixture cleanup' };
      }
    } else if (typeof res.state === 'string' && res.state !== 'run') {
      return { kind: 'outside', phase: 'hook' };
    }
  } else {
    if (isFirstAttempt && hooks && (hooks.afterEach === 'pass' || hooks.afterEach === 'fail')) {
      return { kind: 'outside', phase: 'hook' };
    }
    if (repeatCount === 0 && res.state === 'pass') {
      return { kind: 'outside', phase: 'hook' };
    }
    if (hasBeforeEach || hasCustomFixtures) {
      return { kind: 'absent', reason: 'Vitest worker state cannot distinguish a retried or repeated test body from post-test beforeEach or fixture cleanup' };
    }
  }
  titles.reverse();
  const filepath =
    cur.file && typeof cur.file === 'object' && typeof cur.file.filepath === 'string' && cur.file.filepath.length > 0
      ? cur.file.filepath
      : typeof w.filepath === 'string' && w.filepath.length > 0
        ? w.filepath
        : undefined;
  return filepath ? { kind: 'test', titlePath: titles, filepath } : { kind: 'test', titlePath: titles };
})()`

/**
 * Self-contained V8 expression that evaluates {@link VITEST_TEST_WINDOW_EXPRESSION} and encodes the flat window result as a JSON string without calling `JSON.stringify` (avoiding spy side effects such as `vi.spyOn(JSON, 'stringify')` and local `JSON` shadowing on paused call frames).
 * Used by {@link OwnedNodeTestRun.readVitestTestWindowOnFrame} with DAP `evaluate` (`context: 'variables'`).
 */
export const VITEST_TEST_WINDOW_JSON_EXPRESSION = `(() => {
  const v = ${VITEST_TEST_WINDOW_EXPRESSION};
  const esc = (s) => {
    let out = '"';
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 34) out += '\\\\"';
      else if (c === 92) out += '\\\\\\\\';
      else if (c === 8) out += '\\\\b';
      else if (c === 12) out += '\\\\f';
      else if (c === 10) out += '\\\\n';
      else if (c === 13) out += '\\\\r';
      else if (c === 9) out += '\\\\t';
      else if (c < 32 || (c >= 0xd800 && c <= 0xdfff)) {
        out += '\\\\u' + c.toString(16).padStart(4, '0');
      } else out += s[i];
    }
    return out + '"';
  };
  if (v.kind === 'outside') return '{"kind":"outside","phase":' + esc(v.phase) + '}';
  if (v.kind === 'absent') return '{"kind":"absent","reason":' + esc(v.reason) + '}';
  let arr = '[';
  for (let i = 0; i < v.titlePath.length; i++) {
    if (i > 0) arr += ',';
    arr += esc(v.titlePath[i]);
  }
  arr += ']';
  return '{"kind":"test","titlePath":' + arr + (v.filepath ? ',"filepath":' + esc(v.filepath) : '') + '}';
})()`

/** Quote characters js-debug may wrap a DAP `evaluate` string result in. */
const EVALUATE_QUOTES = new Set(["'", '"', '`'])

/**
 * Strips one outer quote layer and backslash escapes from a DAP `evaluate` string rendering so `JSON.parse` recovers the JSON payload.
 * Called by {@link parseVitestFrameEvaluateResult}.
 */
function unquoteEvaluateString(text: string): string {
  const quote = text[0]
  if (
    text.length < 2 ||
    !quote ||
    !EVALUATE_QUOTES.has(quote) ||
    !text.endsWith(quote)
  )
    return text
  return text.slice(1, -1).replace(/\\(.)/gs, '$1')
}

/** Attempts to parse a JSON string, returning `undefined` on syntax errors. */
function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * Validates the raw JSON value returned by evaluating {@link VITEST_TEST_WINDOW_EXPRESSION} over CDP.
 * Called by {@link OwnedNodeTestRun.readVitestTestWindow}.
 *
 * @param value - Unchecked CDP `Runtime.evaluate` return value.
 * @returns Validated {@link VitestTestWindow}, or `undefined` when the payload does not match the expected shape.
 * @example
 * ```ts
 * parseVitestTestWindow({ kind: 'test', titlePath: ['cart', 'adds'] }) // => { kind: 'test', titlePath: ['cart', 'adds'] }
 * parseVitestTestWindow(null)                                          // => undefined
 * ```
 */
export function parseVitestTestWindow(
  value: unknown,
): VitestTestWindow | undefined {
  const parsed = vitestTestWindowSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/**
 * Parses a JSON-serialized {@link VitestTestWindow} returned by DAP `evaluate` (`context: 'variables'`) on a paused frame (used as fallback for Vitest `vmThreads` and `vmForks` pools where `__vitest_worker__` lives only on the VM context).
 * Called by {@link OwnedNodeTestRun.readVitestTestWindowOnFrame}.
 *
 * @param result - Raw `result` string from DAP `evaluate` of {@link VITEST_TEST_WINDOW_JSON_EXPRESSION}.
 * @returns Validated {@link VitestTestWindow}, or `undefined` when unreadable or invalid.
 * @example
 * ```ts
 * parseVitestFrameEvaluateResult(`'{"kind":"test","titlePath":["a"]}'`) // => { kind: 'test', titlePath: ['a'] }
 * ```
 */
export function parseVitestFrameEvaluateResult(
  result: unknown,
): VitestTestWindow | undefined {
  if (typeof result !== 'string') return undefined
  const trimmed = result.trim()
  if (trimmed.length === 0) return undefined
  // Direct unquoted JSON object
  if (trimmed.startsWith('{'))
    return parseVitestTestWindow(tryParseJson(trimmed))
  // Double-quoted JSON string literal (JSON.parse unescapes inner quotes/backslashes cleanly)
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = tryParseJson(trimmed)
    if (typeof inner === 'string')
      return parseVitestTestWindow(tryParseJson(inner))
  }
  // Single-quoted or template-quoted js-debug variables preview: preserve JSON escapes first, then fall back to JS-escaped unquoting.
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('`') && trimmed.endsWith('`'))
  ) {
    const quote = trimmed[0]!
    const inner = trimmed.slice(1, -1).replaceAll(`\\${quote}`, quote)
    const direct = parseVitestTestWindow(tryParseJson(inner))
    if (direct !== undefined) return direct
  }
  return parseVitestTestWindow(tryParseJson(unquoteEvaluateString(trimmed)))
}
