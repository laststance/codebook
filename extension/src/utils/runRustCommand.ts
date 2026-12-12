import type {
  BuildClock,
  BuildProcessExit,
  BuildSpawner,
  BuildSpawnRequest,
} from './buildProcessTypes'
import { createBuildOutputTail } from './createBuildOutputTail'
import { createBuildSpawner } from './createBuildSpawner'
import { endBuildTree } from './endBuildTree'

/** Default production clock for Rust process timeouts and kill grace windows. */
export const rustProcessClock: BuildClock = {
  nowMs: () => Date.now(),
  delay(delayMs: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve()
        return
      }
      const onAbort = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, delayMs)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  },
}

/** Options controlling bounded stdout line framing and execution limits for {@link runRustCommand}. */
export type RunRustCommandOptions = Omit<BuildSpawnRequest, 'onOutput'> & {
  timeoutMs: number
  signal: AbortSignal
  /** Maximum UTF-8 bytes allowed for a single stdout line before ending the command with `stdout-limit`. */
  maxLineBytes: number
  /** Maximum total UTF-8 stdout bytes accepted before ending the command with `stdout-limit`. */
  maxStdoutBytes: number
  /** Invoked synchronously for each complete `\n`-delimited stdout line (without trailing `\r`/`\n`). */
  onStdoutLine(line: string): void
  spawner?: BuildSpawner
  clock?: BuildClock
}

/** Structured outcome of a channel-separated bounded Rust CLI command (`cargo metadata`, `cargo test --no-run`, `<exe> --list`). */
export type RustCommandEnd = {
  ending: 'exited' | 'timeout' | 'cancelled' | 'stdout-limit'
  exit: BuildProcessExit | undefined
  /** Whether no member of the command's process tree remained running when the wait ended. */
  treeEnded: boolean
  /** Masked tail lines from stderr (never mixed with stdout JSON records). */
  stderrTail: string[]
}

/**
 * Buffers raw stdout chunks into complete `\n`-terminated lines while enforcing per-line and total byte caps.
 *
 * Why it exists: Cargo's `--message-format=json` and `--list --format terse` records can split across arbitrary `data` chunks, and a noisy or malicious child must not exhaust extension-host memory.
 * Called by {@link runRustCommand}.
 */
function createStdoutLineFramer(
  maxLineBytes: number,
  maxStdoutBytes: number,
  onLine: (line: string) => void,
  onLimitExceeded: () => void,
) {
  let remainder = ''
  let totalBytes = 0
  let overflowed = false

  const emitLine = (raw: string): void => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
      overflowed = true
      onLimitExceeded()
      return
    }
    onLine(line)
  }

  return {
    push(chunk: string): void {
      if (overflowed || !chunk) return
      totalBytes += Buffer.byteLength(chunk, 'utf8')
      if (totalBytes > maxStdoutBytes) {
        overflowed = true
        onLimitExceeded()
        return
      }
      const combined = remainder + chunk
      const lines = combined.split('\n')
      remainder = lines.pop() ?? ''
      for (const line of lines) {
        if (overflowed) return
        emitLine(line)
      }
      if (Buffer.byteLength(remainder, 'utf8') > maxLineBytes) {
        overflowed = true
        onLimitExceeded()
      }
    },
    finish(): void {
      if (overflowed || !remainder) return
      const final = remainder
      remainder = ''
      emitLine(final)
    },
  }
}

/**
 * Runs one Rust toolchain or test-listing command in a detached process group with strict pre-spawn cancellation, channel-separated stdout line framing, masked stderr tail capture, and confirmed process-tree teardown.
 *
 * Why it exists: `runBuildProcess` merges stdout/stderr into a single masked tail and spawns before checking an already-aborted signal; Cargo JSON artifact discovery and `--list --format terse` need uncorrupted stdout framing plus strict cancellation before spawn.
 * Called by {@link planRustTestExecution} (`cargo metadata`), {@link buildRustTestBinary} (`cargo test --no-run` and `<exe> --list`), and {@link resolveRustToolchain}.
 *
 * @param options - Command path, arguments, cwd, environment, timeout, abort signal, caps, and line callback.
 * @returns The command's ending status, exit code/signal, confirmed `treeEnded` flag, and masked stderr tail.
 *
 * @example
 * ```ts
 * const end = await runRustCommand({
 *   executable: '/usr/bin/cargo',
 *   arguments: ['--version'],
 *   cwd: '/tmp/probe',
 *   environment: { PATH: '/usr/bin' },
 *   timeoutMs: 5_000,
 *   signal: controller.signal,
 *   maxLineBytes: 64_000,
 *   maxStdoutBytes: 256_000,
 *   onStdoutLine(line) { lines.push(line) },
 * })
 * ```
 */
export async function runRustCommand(
  options: RunRustCommandOptions,
): Promise<RustCommandEnd> {
  // Check cancellation before spawning any OS process.
  if (options.signal.aborted)
    return {
      ending: 'cancelled',
      exit: undefined,
      treeEnded: true,
      stderrTail: [],
    }
  const spawner = options.spawner ?? createBuildSpawner
  const clock = options.clock ?? rustProcessClock
  const stderr = createBuildOutputTail()
  let hitLimit = (): void => undefined
  const limitExceeded = new Promise<'stdout-limit'>((resolve) => {
    hitLimit = (): void => resolve('stdout-limit')
  })
  const framer = createStdoutLineFramer(
    options.maxLineBytes,
    options.maxStdoutBytes,
    options.onStdoutLine,
    hitLimit,
  )
  const proc = spawner({
    executable: options.executable,
    arguments: options.arguments,
    cwd: options.cwd,
    environment: options.environment,
    onOutput(text, channel) {
      if (channel === 'stdout') framer.push(text)
      else stderr.push(text, 'stderr')
    },
  })
  const budget = new AbortController()
  let onCancel = (): void => undefined
  const cancelled = new Promise<'cancelled'>((resolve) => {
    onCancel = (): void => resolve('cancelled')
    if (options.signal.aborted) onCancel()
    else options.signal.addEventListener('abort', onCancel, { once: true })
  })
  let exit: BuildProcessExit | undefined
  try {
    const ending = await Promise.race([
      proc.exited.then((status) => {
        exit = status
        return 'exited' as const
      }),
      clock
        .delay(options.timeoutMs, budget.signal)
        .then(() => 'timeout' as const),
      cancelled,
      limitExceeded,
    ])
    const treeEnded =
      ending === 'exited' && proc.isTreeGone()
        ? true
        : await endBuildTree(proc, clock)
    if (ending === 'exited') framer.finish()
    return { ending, exit, treeEnded, stderrTail: stderr.finish() }
  } finally {
    budget.abort()
    options.signal.removeEventListener('abort', onCancel)
  }
}
