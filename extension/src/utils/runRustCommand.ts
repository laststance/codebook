import type {
  BuildClock,
  BuildProcessExit,
  BuildSpawner,
  BuildSpawnRequest,
} from './buildProcessTypes'
import { cancellationOf } from './cancellationOf'
import { createBuildOutputTail } from './createBuildOutputTail'
import { createBuildSpawner } from './createBuildSpawner'
import { endBuildTree } from './endBuildTree'
import { stripTerminalControls } from './stripTerminalControls'

/** Default production clock for Rust process timeouts and kill grace windows. */
const rustProcessClock: BuildClock = {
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
  /** Ends the command with `silent` once neither channel wrote anything for this long, asked again whenever that time is over; without it only {@link RunRustCommandOptions.timeoutMs} counts. */
  silenceLimitMs?(): number
  /** Reads each raw stderr chunk first and gives back what the tail keeps of it, and at the end what is left. */
  stderrReader?: { read(text: string): string; end(): string }
  spawner?: BuildSpawner
  clock?: BuildClock
}

/** Structured outcome of a channel-separated bounded Rust CLI command (`cargo metadata`, `cargo test --no-run`, `<exe> --list`). */
export type RustCommandEnd = {
  /** `stdout-limit` also for a command that exited while its leftover tree went on writing past a bound; `exit` then keeps that exit. */
  ending: 'exited' | 'timeout' | 'silent' | 'cancelled' | 'stdout-limit'
  exit: BuildProcessExit | undefined
  /** Whether no member of the command's process tree remained running when the wait ended. */
  treeEnded: boolean
  /** Masked tail lines from stderr (never mixed with stdout JSON records), without color codes. */
  stderrTail: string[]
}

/**
 * A line as its bound measures it: without the carriage return of a CRLF line end, which belongs to the line break.
 * Called by the framer of {@link runRustCommand} for each complete line and for the unfinished rest, whose last carriage return waits for the next character to say whether it ends the line.
 * @param text - A line without its `\n`, or the unfinished rest of the output.
 * @returns The text without one trailing `\r`.
 * @example withoutLineEndReturn('abc\r') // => 'abc'
 */
function withoutLineEndReturn(text: string): string {
  return text.endsWith('\r') ? text.slice(0, -1) : text
}

/**
 * Buffers raw stdout chunks into complete `\n`-terminated lines while enforcing per-line and total byte caps.
 *
 * Why it exists: Cargo's `--message-format=json` and `--list --format terse` records can split across arbitrary `data` chunks, and a noisy or malicious child must not exhaust extension-host memory. The framer remembers that a bound was exceeded, so a bound reached after the command's exit (while its leftover tree is ended) still reads as one.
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

  const overflow = (): void => {
    overflowed = true
    onLimitExceeded()
  }
  const emitLine = (raw: string): void => {
    const line = withoutLineEndReturn(raw)
    if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
      overflow()
      return
    }
    onLine(line)
  }

  return {
    push(chunk: string): void {
      if (overflowed || !chunk) return
      totalBytes += Buffer.byteLength(chunk, 'utf8')
      if (totalBytes > maxStdoutBytes) {
        overflow()
        return
      }
      const combined = remainder + chunk
      const lines = combined.split('\n')
      remainder = lines.pop() ?? ''
      for (const line of lines) {
        if (overflowed) return
        emitLine(line)
      }
      // A last carriage return may be the first half of a CRLF the next chunk completes, so it is not counted yet.
      if (
        Buffer.byteLength(withoutLineEndReturn(remainder), 'utf8') >
        maxLineBytes
      )
        overflow()
    },
    finish(): void {
      if (overflowed || !remainder) return
      const final = remainder
      remainder = ''
      emitLine(final)
    },
    /** Whether a bound was exceeded at any time, also after the command exited. */
    hasOverflowed: (): boolean => overflowed,
  }
}

/**
 * Says how a command ended once its tree was ended and its output read to the end: an exit whose stdout went over a bound meanwhile (a child that kept the pipe open wrote on while the leftover tree was ended) is no clean exit.
 * Called by {@link runRustCommand} after the cleanup and the framer's last line.
 * @param ending - What ended the wait first.
 * @param hasOverflowed - Whether stdout went over a bound at any time.
 * @returns `stdout-limit` for an exit whose stdout went over a bound, else the first ending; a timeout or a cancellation keeps its own word.
 * @example endingAfterCleanup('exited', true) // => 'stdout-limit'
 */
function endingAfterCleanup(
  ending: RustCommandEnd['ending'],
  hasOverflowed: boolean,
): RustCommandEnd['ending'] {
  return ending === 'exited' && hasOverflowed ? 'stdout-limit' : ending
}

/**
 * Waits until a command has written nothing for the given time.
 * Called by {@link runRustCommand} for a build, in the race of everything that ends it.
 * @param limitMs - The longest silence, which what the command wrote may have changed.
 * @param lastOutputAtMs - When the command last wrote, by the same clock.
 * @param clock - The command's clock.
 * @param ended - Aborted once the race is over, which ends the wait without an answer of its own.
 * @example await silenceOf(() => 300_000, () => lastOutputAtMs, clock, budget.signal) // => 'silent'
 */
async function silenceOf(
  limitMs: () => number,
  lastOutputAtMs: () => number,
  clock: BuildClock,
  ended: AbortSignal,
): Promise<'silent'> {
  while (!ended.aborted) {
    const leftMs = lastOutputAtMs() + limitMs() - clock.nowMs()
    if (leftMs <= 0) break
    // What the command writes meanwhile moves the end, so the wait looks again.
    await clock.delay(leftMs, ended)
  }
  return 'silent'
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
  let lastOutputAtMs = clock.nowMs()
  const proc = spawner({
    executable: options.executable,
    arguments: options.arguments,
    cwd: options.cwd,
    // Node writes its coverage folder into the object a child is started with; the caller's stays as it is.
    environment: { ...options.environment },
    onOutput(text, channel) {
      if (text) lastOutputAtMs = clock.nowMs()
      if (channel === 'stdout') framer.push(text)
      else stderr.push(options.stderrReader?.read(text) ?? text, 'stderr')
    },
  })
  const budget = new AbortController()
  const cancellation = cancellationOf(options.signal)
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
      cancellation.cancelled,
      limitExceeded,
      ...(options.silenceLimitMs === undefined
        ? []
        : [
            silenceOf(
              options.silenceLimitMs,
              () => lastOutputAtMs,
              clock,
              budget.signal,
            ),
          ]),
    ])
    // The race is over: its timers must not outlive it while the tree is ended.
    budget.abort()
    const treeEnded =
      ending === 'exited' && proc.isTreeGone()
        ? true
        : await endBuildTree(proc, clock)
    if (ending === 'exited') framer.finish()
    stderr.push(options.stderrReader?.end() ?? '', 'stderr')
    return {
      ending: endingAfterCleanup(ending, framer.hasOverflowed()),
      exit,
      treeEnded,
      // A project can make Cargo color its output everywhere, and an error message quotes these lines.
      stderrTail: stderr
        .finish()
        .map(stripTerminalControls)
        .filter((line) => line.trim() !== ''),
    }
  } finally {
    budget.abort()
    cancellation.release()
  }
}
