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
  const w = globalThis.__vitest_worker__;
  if (!w || typeof w !== 'object') {
    return { kind: 'absent', reason: 'Vitest worker state (__vitest_worker__) is unavailable in this runtime context' };
  }
  const cur = w.current;
  if (!cur || typeof cur !== 'object') {
    return { kind: 'outside', phase: 'outside' };
  }
  const hooks = cur.result && typeof cur.result === 'object' ? cur.result.hooks : undefined;
  if (cur.type !== 'test') {
    const inAllHook = hooks && typeof hooks === 'object' && (hooks.beforeAll === 'run' || hooks.afterAll === 'run');
    return { kind: 'outside', phase: inAllHook ? 'hook' : 'outside' };
  }
  if (hooks && typeof hooks === 'object') {
    if (hooks.beforeEach === 'run') return { kind: 'outside', phase: 'beforeEach' };
    if (hooks.afterEach === 'run') return { kind: 'outside', phase: 'afterEach' };
    if (hooks.beforeAll === 'run' || hooks.afterAll === 'run') return { kind: 'outside', phase: 'hook' };
  }
  if (cur.result && typeof cur.result === 'object' && typeof cur.result.state === 'string' && cur.result.state !== 'run') {
    return { kind: 'outside', phase: 'hook' };
  }
  const titles = [];
  const seen = new Set();
  for (let task = cur, depth = 0; task && typeof task === 'object' && depth < 64 && !seen.has(task); task = task.suite, depth++) {
    seen.add(task);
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
