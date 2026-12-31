import { spawn } from 'node:child_process'
import { basename } from 'node:path'

import {
  NODE_SERVER_DEBUGGER_DETACH_TIMEOUT_MS,
  NODE_SERVER_GROUP_EXIT_POLL_MS,
  NODE_SERVER_KILL_BY_MS,
  NODE_SERVER_KILL_CHECK_LEAD_MS,
  NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES,
  NODE_SERVER_STOP_DEADLINE_MS,
  NODE_TEST_ATTACH_TIMEOUT_MS,
} from '../constants'
import { BASELINE_TIER_OFF_PRELOAD } from '../runtimeSupport/baselineTierOffPath'
import {
  BUN_SCRIPT_BOOTSTRAP_FILE_NAME,
  BUN_SCRIPT_HOLD_TOKEN_VARIABLE,
  BUN_SCRIPT_PARENT_PID_VARIABLE,
  isBunScriptHoldToken,
} from '../runtimeSupport/bunScriptHold'
import { NANOSECONDS_PER_MILLISECOND } from '../runtimeSupport/constants'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { bootstrapMaskForms } from './bootstrapMaskForms'
import { buildNodeServerEnvironment } from './buildNodeServerEnvironment'
import type {
  KnownValueMask,
  ProcessOutputEvent,
  ProcessOutputOptions,
} from './captureProcessOutput'
import {
  confirmLaunchedGroup,
  type LaunchedGroupVerdict,
} from './confirmLaunchedGroup'
import { isProcessGone } from './isProcessGone'
import { isProcessGroupGone } from './isProcessGroupGone'
import { journaledLaunchOf, launchCommandOf } from './nodeServerLaunchCommand'
import { withNodeFirst } from './pathWithNodeFirst'
import { readNodeInspectorEndpoint } from './readNodeInspectorEndpoint'
import { readProcessCwd } from './readProcessCwd'
import { readProcessStart } from './readProcessStart'
import type { ResolvedNodeServerLaunch } from './resolveNodeServerLaunch'
import type { CauseRoots } from './sanitizeCause'
import { signalProcessGroup } from './signalProcessGroup'
import { watchOwnedProcess } from './watchOwnedProcess'

/** What a node-server launch runs: the checked real paths ({@link ResolvedNodeServerLaunch}), the opened repository they lie in, and the external Node. */
type NodeServerLaunchRequest = ResolvedNodeServerLaunch & {
  /** The opened repository's real root; the journal names paths relative to it. */
  workspace: string
  /** The external Node executable and its version. */
  node: { executable: string; version: string }
  /** The private roots the server's output must not carry; hidden statefully, across chunk boundaries, before the output is journaled or stored ({@link captureProcessOutput}). */
  privateRoots?: CauseRoots
  /** The run's known secret values; masked statefully in the server's output, across chunk boundaries, before it is journaled or stored ({@link captureProcessOutput}). */
  knownValues?: KnownValueMask
  /** Gives the output out in the order and with the times it arrived in, across both channels and the reports of {@link launchNodeServer}'s `reportInOrder`; only with `knownValues`. */
  keepsArrivalOrder?: boolean
  /** Sees the server's raw decoded output per channel before hiding and masking, to read the runtime's own fixed notices ({@link ProcessOutputOptions.onRawText}). */
  onRawText?: ProcessOutputOptions['onRawText']
  /** `node-script` with `loader: "bun"` only: 32-lowercase-hex per-run pre-entry hold token passed privately in the spawn environment (never listed in `inheritedVariables` and always masked in output). */
  bunScriptHoldToken?: string
  /** When `true`, filters inspector announcement banners from recorded output events while still allowing `inspectorEndpoint()` to read the raw announcement. */
  dropInspectorLines?: boolean
}

/** How an owned server process ended. */
export type NodeServerExit = {
  exitCode: number | null
  signal: NodeJS.Signals | null
}

/**
 * What a close can be told beyond the debugger's detach: the stop's clock and bounds, and the signals and identity check it uses. Every field defaults to the product's own; the run supplies the first two and a test any.
 */
export type NodeServerCloseOptions = {
  /** Milliseconds since the stop was admitted, which the detach, the TERM grace and the group wait share; counted from the close call when absent. */
  sinceAdmissionMs?: () => number
  /** Reads whether the group is still the launched one ({@link confirmLaunchedGroup}), before each signal of a retried close; the launcher's own reading of its leader when absent. */
  confirmGroup?: () => Promise<LaunchedGroupVerdict>
  /** Whether the stop is a retry of an earlier one that may have signalled the group before any close ran (the run's own count): such a close confirms the group before each signal from its first call on. */
  retried?: boolean
  /** By when SIGKILL has been sent; {@link NODE_SERVER_KILL_BY_MS} unless a test names its own. */
  killByMs?: number
  /** The stop's whole deadline; {@link NODE_SERVER_STOP_DEADLINE_MS} unless a test names its own. */
  deadlineMs?: number
  /** Delivers a signal to the group; {@link signalProcessGroup} unless a test names its own. */
  signalGroup?: typeof signalProcessGroup
  /** Says whether the group has no member left; {@link isProcessGroupGone} unless a test names its own. */
  isGroupGone?: typeof isProcessGroupGone
}

/** A close's options with the product's own clock, bounds, signal and probe filled in ({@link resolveCloseOptions}). */
type ResolvedCloseOptions = Required<
  Pick<
    NodeServerCloseOptions,
    | 'sinceAdmissionMs'
    | 'killByMs'
    | 'deadlineMs'
    | 'signalGroup'
    | 'isGroupGone'
  >
>

/**
 * Fills a close's options with the product's own: the stop's clock counted from the close call, {@link NODE_SERVER_KILL_BY_MS}, {@link NODE_SERVER_STOP_DEADLINE_MS}, {@link signalProcessGroup} and {@link isProcessGroupGone}.
 * Why: a test names its own clock, bounds and signals, and the run names the stop's admission clock; the close reads one resolved set. Called by the close of {@link launchNodeServer}.
 * @param options - What the caller named ({@link NodeServerCloseOptions}).
 * @param closeStartedAt - When the close began (`performance.now()`), the clock's start when no admission clock was named.
 * @returns The resolved clock, bounds, signal and probe.
 * @example
 * resolveCloseOptions({}, performance.now()).killByMs // => 5000
 */
function resolveCloseOptions(
  options: NodeServerCloseOptions,
  closeStartedAt: number,
): ResolvedCloseOptions {
  return {
    sinceAdmissionMs:
      options.sinceAdmissionMs ??
      ((): number => performance.now() - closeStartedAt),
    killByMs: options.killByMs ?? NODE_SERVER_KILL_BY_MS,
    deadlineMs: options.deadlineMs ?? NODE_SERVER_STOP_DEADLINE_MS,
    signalGroup: options.signalGroup ?? signalProcessGroup,
    isGroupGone: options.isGroupGone ?? isProcessGroupGone,
  }
}

/**
 * Starts a retried close's second identity check of its group shortly before the kill bound and keeps its answer for the bound.
 * Why: the group id a retried close signalled with SIGTERM may belong to another process group by the kill bound, so SIGKILL goes only to a group confirmed then; started {@link NODE_SERVER_KILL_CHECK_LEAD_MS} early, the check never pushes SIGKILL past the bound. Called by {@link endGroupBySignals} right after SIGTERM.
 * @param mayStillSignal - The identity check: `true` for the launched group, `false` for one gone or replaced; it throws when it cannot tell.
 * @param delayMs - How long after now the check starts (at once when not positive).
 * @returns `answer()`, read at the kill bound: the check's verdict; it throws the check's own error, or one naming the bound when the check has not answered yet. `cancel()`: drops a check that has not started.
 * @example
 * const killCheck = scheduleKillCheck(mayStillSignal, msUntil(killByMs) - NODE_SERVER_KILL_CHECK_LEAD_MS)
 * killCheck.answer() // => true at the bound for the launched group
 */
function scheduleKillCheck(
  mayStillSignal: () => Promise<boolean>,
  delayMs: number,
): { answer: () => boolean; cancel: () => void } {
  let outcome:
    | { kind: 'pending' }
    | { kind: 'answered'; isLaunched: boolean }
    | { kind: 'failed'; error: unknown } = { kind: 'pending' }
  const timer = setTimeout(
    () => {
      mayStillSignal().then(
        (isLaunched) => {
          outcome = { kind: 'answered', isLaunched }
        },
        (error: unknown) => {
          outcome = { kind: 'failed', error }
        },
      )
    },
    Math.max(0, delayMs),
  )
  return {
    answer: () => {
      if (outcome.kind === 'answered') return outcome.isLaunched
      if (outcome.kind === 'failed') throw outcome.error
      // A check still running at the bound would push SIGKILL past it: nothing is signalled.
      throw new Error(
        'Node server process group could not be confirmed as the launched one by the kill bound, so it was not signalled again.',
      )
    },
    cancel: (): void => clearTimeout(timer),
  }
}

/**
 * Ends an owned process group with SIGTERM, then SIGKILL when it has not ended by the kill bound.
 * Why: a server or a process it started may ignore SIGTERM, so the escalation covers the whole group and lands by the kill bound. A retried close confirms the group before SIGTERM and again just before the kill bound ({@link scheduleKillCheck}), since the group id may have gone to another group in between; that second check starts early enough that it never pushes SIGKILL past the bound. Called by the close of {@link launchNodeServer}.
 * @param input - The group, the identity check, whether the close is a retry, the signal, the group probe, the wait for the group's end, the time left until a bound and the two bounds.
 * @returns
 * - `false` when the group ended after SIGTERM, was gone or replaced at the kill bound, or nothing was signalled
 * - `true` only when SIGKILL was sent
 * @throws When an identity check cannot tell whose group it is or has not answered by the kill bound, when the probe at the kill bound cannot tell whether members remain (no SIGKILL is sent in these cases), or the group outlives SIGKILL until the deadline.
 * @example
 * await endGroupBySignals({ processGroup: 4242, mayStillSignal: async () => true, isRetry: false, signalGroup, isGroupGone, waitForRelease, msUntil: (boundMs) => boundMs, killByMs: 5_000, deadlineMs: 10_000 }) // => false
 */
async function endGroupBySignals(input: {
  processGroup: number
  mayStillSignal: () => Promise<boolean>
  isRetry: boolean
  signalGroup: typeof signalProcessGroup
  isGroupGone: typeof isProcessGroupGone
  waitForRelease: (boundMs: number) => Promise<void>
  msUntil: (boundMs: number) => number
  killByMs: number
  deadlineMs: number
}): Promise<boolean> {
  if (!(await input.mayStillSignal())) return false
  input.signalGroup(input.processGroup, 'SIGTERM')
  // A retried close checks the group again shortly before the kill bound: an id signalled with SIGTERM may belong to another group by then.
  const killCheck = input.isRetry
    ? scheduleKillCheck(
        input.mayStillSignal,
        input.msUntil(input.killByMs) - NODE_SERVER_KILL_CHECK_LEAD_MS,
      )
    : undefined
  try {
    await input.waitForRelease(input.killByMs)
    return false
  } catch {
    // SIGTERM did not end the group by the kill bound. A retry kills only a group its second check confirmed; a check that failed or has not answered throws, and nothing is killed.
    if (killCheck && !killCheck.answer()) return false
    // A probe that throws cannot tell, so it propagates and nothing is killed.
    if (input.isGroupGone(input.processGroup)) return false
    input.signalGroup(input.processGroup, 'SIGKILL')
    await input.waitForRelease(input.deadlineMs)
    return true
  } finally {
    killCheck?.cancel()
  }
}

/**
 * Starts a repository's own server entry as `node --inspect-brk=127.0.0.1:0 --require <Codebook's baseline switch> [--import <Codebook's request-context preload>] [--import <the repository's tsx loader>] <entry>`, or for `loader: "bun"` as `bun --no-install --preload <Codebook's inspector bootstrap> <entry>` ({@link launchCommandOf}), in its package root, in a process group of its own, with the restricted environment of {@link buildNodeServerEnvironment} and the plain variables the run declares (`environment`); Codebook sets no other variable, never the port by itself, and never reads the server's `.env`.
 * A node server stays paused before its first line until a debugger releases it; a Bun server waits in the bootstrap until a debugger attaches and lets it run. Readiness and listener ownership are the run's checks.
 * Called by the node-server run after {@link resolveNodeServerLaunch} checked the real paths.
 * @param launch - The checked real paths, the repository root and the external Node ({@link NodeServerLaunchRequest}).
 * @param record - The run's journal: `node-server.started` (sanitized argv, inherited variable names, the loader path and Node version, or for Bun the loader and the Bun release, `secretEnvironmentInherited: false`) and `node-server.closed`.
 * @param onOutput - Receives each redacted, stamped output chunk at once, in arrival order.
 * @returns The owned server: its pid and process group, output, inspector endpoint, exit and close.
 * @example
 * const server = await launchNodeServer({ workspace: '/repo', packageRoot: '/repo/apps/api', entry: '/repo/apps/api/src/server.ts', loader, node: { executable: '/usr/local/bin/node', version: '26.10.0' } }, record)
 * const endpoint = await server.inspectorEndpoint(signal) // => 'ws://127.0.0.1:58209/543bb4f3-…'
 */
/** Validates that `bunScriptHoldToken` is present and well-formed iff launching the Bun script bootstrap, and absent on non-Bun or server-bootstrap launches. */
function assertValidBunScriptHoldToken(launch: NodeServerLaunchRequest): void {
  const isScriptBootstrap =
    launch.loader.kind === 'bun' &&
    basename(launch.loader.bootstrap) === BUN_SCRIPT_BOOTSTRAP_FILE_NAME
  if (launch.bunScriptHoldToken !== undefined) {
    if (!isScriptBootstrap)
      throw new Error(
        'Bun script hold token is valid only for Bun script bootstrap launches.',
      )
    if (!isBunScriptHoldToken(launch.bunScriptHoldToken))
      throw new Error('Malformed Bun script hold token.')
    return
  }
  if (isScriptBootstrap)
    throw new Error('Bun script bootstrap launch requires a valid hold token.')
}

/** Builds fixed preload/bootstrap paths (raw, realpath, `file://`, relative, and escaped forms) and hold token values masked across streaming output. */
function launchFixedMaskValues(launch: NodeServerLaunchRequest): string[] {
  if (launch.loader.kind !== 'bun') return [BASELINE_TIER_OFF_PRELOAD]
  return [
    ...new Set([
      ...bootstrapMaskForms(
        launch.loader.bootstrap,
        launch.workspace,
        launch.packageRoot,
      ),
      ...(launch.bunScriptHoldToken ? [launch.bunScriptHoldToken] : []),
    ]),
  ]
}

export async function launchNodeServer(
  launch: NodeServerLaunchRequest,
  record: (type: string, detail?: unknown) => unknown,
  onOutput?: (event: ProcessOutputEvent) => void | Promise<void>,
) {
  const startedAt = process.hrtime.bigint()
  assertValidBunScriptHoldToken(launch)
  const { program, args } = launchCommandOf(launch)
  // Keep the inherited environment list separate from private per-run control variables so `node-server.started` never publishes them.
  const inheritedEnvironment = buildNodeServerEnvironment()
  const spawnEnvironment = {
    ...inheritedEnvironment,
    // The declaration was refused if it named an inherited variable that decides where programs and folders lie.
    ...launch.environment,
    ...(launch.bunScriptHoldToken === undefined
      ? {}
      : {
          [BUN_SCRIPT_HOLD_TOKEN_VARIABLE]: launch.bunScriptHoldToken,
          [BUN_SCRIPT_PARENT_PID_VARIABLE]: String(process.pid),
        }),
  }
  const child = spawn(program, args, {
    cwd: launch.packageRoot,
    // Bun runs without a Node of Codebook's.
    env:
      program === launch.node.executable
        ? withNodeFirst(spawnEnvironment, program)
        : spawnEnvironment,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let closing: Promise<NodeServerExit> | undefined
  let closeAttempts = 0
  // The leader's identity is read at launch, while the leader surely is the launched process, for the checks of a retried close.
  const launchedStart = child.pid
    ? readProcessStart(child.pid).catch(() => undefined)
    : undefined
  // Mask extension preload/bootstrap paths (including `file://` URL form for spaces/Windows paths) and the per-run Bun hold token across every output stream.
  const fixedValues = launchFixedMaskValues(launch)
  const { exit, exitEvent, exitFact, hasExited, failure, capture } =
    watchOwnedProcess(child, {
      startedAt,
      onOutput,
      pendingLimitBytes: NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES,
      overflowMessage:
        'Node server output capture failed: output outpaced its delivery beyond its limit.',
      failurePrefix: 'Node server output capture failed',
      ...(launch.privateRoots ? { privateRoots: launch.privateRoots } : {}),
      ...(launch.knownValues ? { knownValues: launch.knownValues } : {}),
      ...(launch.keepsArrivalOrder ? { keepsArrivalOrder: true } : {}),
      ...(launch.onRawText ? { onRawText: launch.onRawText } : {}),
      ...(launch.dropInspectorLines ? { dropInspectorLines: true } : {}),
      fixedValues,
    })
  const exitOf = (): NodeServerExit => ({
    exitCode: child.exitCode,
    signal: child.signalCode,
  })
  record('node-server.started', {
    pid: child.pid,
    ...journaledLaunchOf(launch),
    inheritedVariables: Object.keys(inheritedEnvironment).sort(),
    ...(launch.environment
      ? { declaredVariables: Object.keys(launch.environment) }
      : {}),
    secretEnvironmentInherited: false,
  })
  return {
    pid: child.pid,
    processGroup: child.pid,
    elapsedMs: () =>
      Number(process.hrtime.bigint() - startedAt) / NANOSECONDS_PER_MILLISECOND,
    /** The last redacted output, for a failure's cause. @example server.output() // => 'fixture listening on 127.0.0.1:4100\n' */
    output: () => capture.tail(),
    // Present only for a launch given `knownValues`, so a launcher without them (or a test's fake) stays a valid owned process.
    ...(launch.knownValues
      ? {
          /** Publishes the output held for known values that is settled under the current mask, as the run calls when its sign-in response is read. @example server.releaseHeldOutput?.() */
          releaseHeldOutput: (): void => capture.releaseHeld(),
          /** Discards the output held for known values, reporting its bytes through the mask's `onWithheld`, as the run calls when its sign-in ends without a session. @example server.dropHeldOutput?.() */
          dropHeldOutput: (): void => capture.dropHeld(),
          /** Runs a report in its place behind the output that arrived before it, as the run calls for its history's answers and stops; at once unless the launch keeps the order of arrival. @example server.reportInOrder?.(() => history.response(…)) */
          reportInOrder: (report: () => void): void =>
            capture.reportInOrder(report),
        }
      : {}),
    /** How the process ended, or `undefined` while it runs. @example server.exited() // => { exitCode: 3, signal: null } */
    exited: (): NodeServerExit | undefined =>
      hasExited() ? exitOf() : undefined,
    /** How the process ended once its `exit` event fired, or `undefined` before. Unlike {@link exited} it does not wait for the output pipes to close, so a descendant that holds them open does not hide the leader's exit. @example server.exitedEvent() // => { exitCode: 0, signal: null } */
    exitedEvent: (): NodeServerExit | undefined => exitFact(),
    /** Settles with how the process ended at its `exit` event, before `close` when a descendant holds the pipes open. @example (await server.whenExitEvent()).signal // => null */
    whenExitEvent: (): Promise<NodeServerExit> => exitEvent,
    /** Settles with how the process ended once it exits, however long that takes; the run watches it to learn of an exit nobody asked for. @example (await server.whenExited()).exitCode // => 3 */
    whenExited: (): Promise<NodeServerExit> => exit.then(exitOf),
    /** Waits for this process's complete inspector announcement within {@link NODE_TEST_ATTACH_TIMEOUT_MS}, never guessing an endpoint from a partial line. @example await server.inspectorEndpoint(signal) // => 'ws://127.0.0.1:58209/…' */
    async inspectorEndpoint(signal: AbortSignal): Promise<string> {
      return waitUntil(
        () => {
          const ended = failure()
          if (ended) throw ended
          if (hasExited())
            throw new Error(
              `Node server exited before debugger attachment: ${child.exitCode ?? child.signalCode}`,
            )
          return readNodeInspectorEndpoint(capture.announcement())
        },
        'owned Node server inspector announcement',
        NODE_TEST_ATTACH_TIMEOUT_MS,
        signal,
      )
    },
    /** Reports how the process ended once it exits within `timeoutMs`, or `undefined` while it still runs. @example await server.waitForExit(2_000) // => { exitCode: 0, signal: null } */
    async waitForExit(timeoutMs: number): Promise<NodeServerExit | undefined> {
      try {
        await awaitResponse(
          exit,
          'owned Node server exit',
          undefined,
          timeoutMs,
        )
      } catch {
        return undefined
      }
      return exitOf()
    },
    /**
     * Ends the whole owned process group inside the stop's budget: the debugger detaches first (a server handling SIGTERM waits for an attached debugger before it exits, and a paused one cannot run its handler), then SIGTERM, then SIGKILL no later than {@link NODE_SERVER_KILL_BY_MS} after the stop's admission, and the group's exit is awaited until {@link NODE_SERVER_STOP_DEADLINE_MS}. Detach, grace and wait share these two bounds, so a slow detach shortens the grace instead of delaying the kill.
     * A retried close (an earlier close failed, or the run says its stop is a retry) signals only after {@link confirmLaunchedGroup} found the group still the launched one: a replaced group is left alone, an unverifiable one fails the close.
     * @param detachDebugger - Ends the run's debugger session for this process (detach, which resumes it); bounded by {@link NODE_SERVER_DEBUGGER_DETACH_TIMEOUT_MS} and by the kill bound, and skipped when absent.
     * @param options - The stop's clock, bounds and checks ({@link NodeServerCloseOptions}).
     * @returns How the process ended.
     * @throws When a retried close cannot tell whether the group is still the launched one, or the group outlives the SIGKILL until the deadline.
     * @example await server.close(() => session.detach(), { sinceAdmissionMs: () => performance.now() - admittedAt }) // => { exitCode: 0, signal: null }
     */
    async close(
      detachDebugger?: () => Promise<void>,
      options: NodeServerCloseOptions = {},
    ): Promise<NodeServerExit> {
      const attempt = (closing ??= (async () => {
        const {
          sinceAdmissionMs,
          killByMs,
          deadlineMs,
          signalGroup,
          isGroupGone,
        } = resolveCloseOptions(options, performance.now())
        // A stop the run retries is a retry here too, even when its first attempt failed before any close ran.
        const isRetry = closeAttempts++ > 0 || options.retried === true
        // The time left until a bound of the stop, never less than one poll so a check that is already true still runs.
        const timeLeft = (boundMs: number): number =>
          Math.max(boundMs - sinceAdmissionMs(), NODE_SERVER_GROUP_EXIT_POLL_MS)
        if (detachDebugger)
          await awaitResponse(
            detachDebugger(),
            'owned Node server debugger detach',
            undefined,
            Math.min(
              NODE_SERVER_DEBUGGER_DETACH_TIMEOUT_MS,
              timeLeft(killByMs),
            ),
          ).catch(() => undefined)
        const processGroup = child.pid
        // A process that never started has no group to end.
        if (!processGroup) {
          await capture.settled()
          return exitOf()
        }
        // A retried close signals a group id only while it is the launched group's: the first close may have lost it to another process.
        const mayStillSignal = async (): Promise<boolean> => {
          if (!isRetry) return true
          const verdict = await (
            options.confirmGroup ??
            (async () =>
              confirmLaunchedGroup({
                pid: processGroup,
                startedAt: await launchedStart,
                leaderExited: hasExited(),
                readProcessStart,
                readProcessCwd,
                isGroupGone,
                isProcessGone,
              }))
          )()
          if (verdict === 'unverifiable')
            throw new Error(
              'Node server process group could not be confirmed as the launched one, so it was not signalled again.',
            )
          return verdict === 'launched'
        }
        const waitForRelease = async (boundMs: number): Promise<void> => {
          await awaitResponse(
            exit,
            'owned Node server exit',
            undefined,
            timeLeft(boundMs),
          )
          await waitUntil(
            () => isGroupGone(processGroup),
            'owned Node server process group exit',
            timeLeft(boundMs),
            undefined,
            NODE_SERVER_GROUP_EXIT_POLL_MS,
          )
        }
        const killed = await endGroupBySignals({
          processGroup,
          mayStillSignal,
          isRetry,
          signalGroup,
          isGroupGone,
          waitForRelease,
          msUntil: (boundMs) => boundMs - sinceAdmissionMs(),
          killByMs,
          deadlineMs,
        })
        await capture.settled()
        record('node-server.closed', { pid: child.pid, ...exitOf(), killed })
        return exitOf()
      })())
      // Keep a finished close, while a later close retries a failed signal or exit check instead of replaying its rejection.
      try {
        return await attempt
      } catch (cause) {
        if (closing === attempt) closing = undefined
        throw cause
      }
    },
  }
}
