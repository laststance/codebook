import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'

import {
  NODE_TEST_GROUP_RELEASE_MS,
  NODE_TEST_HISTORY_LIMIT_BYTES,
  NODE_TEST_OUTPUT_DRAIN_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
} from '../constants'
import { BUN_TEST_HOLD_TOKEN_VARIABLE } from '../runtimeSupport/bunTestHold'
import { NANOSECONDS_PER_MILLISECOND } from '../runtimeSupport/constants'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { buildNodeTestEnvironment } from './buildNodeTestEnvironment'
import type {
  ProcessOutputCapture,
  ProcessOutputEvent,
} from './captureProcessOutput'
import { isProcessGone } from './isProcessGone'
import { isProcessGroupGone } from './isProcessGroupGone'
import type { PreparedBunTestLaunch } from './prepareBunTestLaunch'
import type { PreparedNodeTestLaunch } from './prepareNodeTestLaunch'
import { readNodeInspectorEndpoint } from './readNodeInspectorEndpoint'
import type { CauseRoots } from './sanitizeCause'
import { signalProcessGroup } from './signalProcessGroup'
import { watchOwnedProcess } from './watchOwnedProcess'

const INSPECTOR_READY_TIMEOUT_MS = 15_000
const SHUTDOWN_TIMEOUT_MS = 5_000
/** One stamped, redacted chunk of an owned test's output ({@link ProcessOutputEvent}). */
export type NodeTestOutputEvent = ProcessOutputEvent

/** Reserves a local port only while choosing one; the later Inspector identity must still be checked against the owned process group. @example const port = await availableInspectorPort() */
async function availableInspectorPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  if (!address || typeof address === 'string')
    throw new Error('Node test inspector did not acquire a loopback port.')
  return address.port
}

/** What {@link launchNodeTest} starts: a sealed Vitest command ({@link prepareNodeTestLaunch}) or a sealed `bun test` command ({@link prepareBunTestLaunch}), with the private roots its output must not carry. */
type OwnedTestLaunch = (
  | Pick<
      PreparedNodeTestLaunch,
      'runner' | 'vitestRoot' | 'execution' | 'program' | 'args'
    >
  | Pick<
      PreparedBunTestLaunch,
      | 'runner'
      | 'workingFolder'
      | 'execution'
      | 'program'
      | 'args'
      | 'holdToken'
    >
) & {
  /** The window's private roots (its storage folders, the opened repository, the home folder); hidden statefully in the test's output, across chunk boundaries, before it is delivered, journaled or kept ({@link captureProcessOutput}). */
  privateRoots?: CauseRoots
}

/** The process one owned test runs as: its program and arguments, its working folder and environment, the inspector port it must announce when the launch chose one, and the facts the start journal records. */
type OwnedTestCommand = {
  program: string
  args: string[]
  cwd: string
  environment: NodeJS.ProcessEnv
  /** The port a Vitest launch reserved for `--inspect-brk`; absent for a Bun launch, whose bootstrap opens the inspector on a free port of its own. */
  inspectorPort?: number
  journal: Record<string, unknown>
}

/**
 * Builds the process of a Vitest launch: `node <vitest.mjs> run … --inspect-brk=<port> …` in its Vitest root, as the package's own `vitest` command runs from it, so its config and its relative paths resolve as there.
 * @param launch - The sealed Vitest command.
 * @param node - External Node executable.
 * @returns The process, with the reserved inspector port the announcement must name.
 * @throws When the sealed arguments hold no single `--inspect-brk`.
 * @example await vitestTestCommand(launch, '/usr/bin/node') // => { program: '/usr/bin/node', args: ['/repo/node_modules/vitest/vitest.mjs', 'run', …, '--inspect-brk=52817', …], cwd: '/repo', inspectorPort: 52817, … }
 */
async function vitestTestCommand(
  launch: Pick<
    PreparedNodeTestLaunch,
    'vitestRoot' | 'execution' | 'program' | 'args'
  >,
  node: string,
): Promise<OwnedTestCommand> {
  const port = await availableInspectorPort()
  const args = launch.args.map((argument) =>
    argument === '--inspect-brk' ? `--inspect-brk=${port}` : argument,
  )
  if (
    args.filter((argument) => argument === `--inspect-brk=${port}`).length !== 1
  )
    throw new Error('Node test launch has no single Inspector pause.')
  return {
    program: node,
    args: [launch.program, ...args],
    cwd: launch.vitestRoot,
    environment: buildNodeTestEnvironment(),
    inspectorPort: port,
    journal: {
      port,
      program: launch.program,
      args,
      cwd: launch.vitestRoot,
      vitestRoot: launch.execution.vitestRoot,
      rootClaim: launch.execution.rootClaim,
    },
  }
}

/**
 * Builds the process of a `bun test` launch: the learner's Bun with the sealed arguments in the working folder, as the package's own `bun test` runs from it, with the run's hold token beside the fixed test environment; the token never reaches the journal.
 * @param launch - The sealed `bun test` command.
 * @returns The process; it names no inspector port, because the bootstrap opens the inspector on a free one.
 * @example bunTestCommand(launch) // => { program: '/Users/learner/.bun/bin/bun', args: ['test', '--no-install', …], cwd: '/repo/packages/app', environment: { CI: 'true', NODE_ENV: 'test', CODEBOOK_BUN_TEST_HOLD: '0f3c…', … }, … }
 */
function bunTestCommand(
  launch: Pick<
    PreparedBunTestLaunch,
    'workingFolder' | 'execution' | 'program' | 'args' | 'holdToken'
  >,
): OwnedTestCommand {
  return {
    program: launch.program,
    args: launch.args,
    cwd: launch.workingFolder,
    environment: {
      ...buildNodeTestEnvironment(),
      [BUN_TEST_HOLD_TOKEN_VARIABLE]: launch.holdToken,
    },
    journal: {
      program: launch.program,
      args: launch.args,
      cwd: launch.workingFolder,
      runner: launch.execution.runner,
      workingFolder: launch.execution.workingFolder,
      bunVersion: launch.execution.bunVersion,
    },
  }
}

/**
 * Tells whether an owned test's process group still has a member and is still the test's, from the system's answers alone.
 * Until the leader's exit is reaped the leader holds its id and is a member, so the group is the test's. Once it is reaped, an id that names a process group is not given to a new process while that group exists: a process that holds the id means the test's group ended and the id was given anew, and with none a group of that id is the test's own, left by its leader.
 * Called by {@link ownedTestGroup} before each signal and at each look while the launcher waits for the group's end.
 * @param processGroup - The group id: the pid of the detached leader.
 * @param leaderReaped - Whether the leader's exit was reaped (its `exit` event fired).
 * @returns
 * - `true` while the leader runs or waits to be reaped, and while a member the exited leader left runs in its group
 * - `false` once the group is gone, or once a process holds the leader's id
 * @throws What {@link isProcessGroupGone} throws: a failed look other than "no such group" and macOS's answer for members not reaped yet.
 * @example
 * isOwnedGroupLive(4242, false) // => true while the test runs
 * isOwnedGroupLive(4242, true)  // => true while a helper the exited test left runs in its group; false once a new process got the id 4242
 */
function isOwnedGroupLive(
  processGroup: number,
  leaderReaped: boolean,
): boolean {
  if (!leaderReaped) return true
  return isProcessGone(processGroup) && !isProcessGroupGone(processGroup)
}

/** The process group an owned test leads, as {@link ownedTestGroup} follows it: looked at and signalled only while it is still the test's. */
type OwnedTestGroup = {
  /** The group id: the pid of the detached leader. */
  id: number
  /** Whether the group still has a member and is still the test's ({@link isOwnedGroupLive}); once seen ended, it stays ended. */
  isLive: () => boolean
  /** Sends a signal to the group while it is live; a group that ended is never signalled again, since its id may name another job's group by then. */
  signal: (signal: NodeJS.Signals) => void
  /** Ends what is left of the group after its leader exited ({@link endExitedTestGroup}): `true` once it ended, `false` while a member outlived SIGKILL. */
  end: () => Promise<boolean>
}

/**
 * Follows the process group an owned test leads, so the launcher signals it, and waits for its end, only while it is still the test's.
 * Why it exists: once the leader's exit is reaped, its id is free again as soon as the group has no member, and another job's process, or a group it leads, may then hold it; a signal sent by number would end that unrelated job (Cycle 0156 /gstack-ship pass 2).
 * Called by {@link launchNodeTest} right after `spawn`; its output's drain ({@link drainExitedTestOutput}) and its release (`close`) signal and look through it.
 * @param processGroup - The group id: the pid of the detached leader.
 * @param isLeaderReaped - Whether the leader's `exit` event fired; until then the leader holds its id.
 * @returns The group's {@link OwnedTestGroup}.
 * @example
 * const group = ownedTestGroup(child.pid, () => exitFact() !== undefined)
 * group.signal('SIGTERM') // signals -4242 only while that group is still the test's
 */
function ownedTestGroup(
  processGroup: number,
  isLeaderReaped: () => boolean,
): OwnedTestGroup {
  let ended = false
  const isLive = (): boolean => {
    // A group seen ended is never the test's again: a group of its id is another job's from then on.
    if (ended) return false
    ended = !isOwnedGroupLive(processGroup, isLeaderReaped())
    return !ended
  }
  const signal = (name: NodeJS.Signals): void => {
    if (isLive()) signalProcessGroup(processGroup, name)
  }
  return {
    id: processGroup,
    isLive,
    signal,
    end: () => endExitedTestGroup(isLive, signal),
  }
}

/**
 * Ends what is left of an exited owned test's process group as the release ends it: SIGTERM, then SIGKILL to a group still the test's {@link NODE_TEST_GROUP_RELEASE_MS} later, each followed by a wait of that bound for the group's end.
 * Why it exists: a helper the test started may handle SIGTERM and keep a timer or a server running, so a signal alone does not show that the group ended (Cycle 0156 /gstack-ship pass 2).
 * Called by {@link ownedTestGroup}'s `end`, which {@link drainExitedTestOutput} runs when the output pipes are still open after their first bound.
 * @param isLive - Whether the group is still live and the test's ({@link OwnedTestGroup.isLive}).
 * @param signal - Signals the group while it is live ({@link OwnedTestGroup.signal}).
 * @returns
 * - `true` once the group ended or is no longer the test's, at once when it already was
 * - `false` while a member is still there one bound after SIGKILL
 * @throws A failed signal or look ({@link signalProcessGroup}, {@link isProcessGroupGone}).
 * @example await endExitedTestGroup(group.isLive, group.signal) // => true once SIGKILL ended a helper that ignores SIGTERM
 */
async function endExitedTestGroup(
  isLive: () => boolean,
  signal: (name: NodeJS.Signals) => void,
): Promise<boolean> {
  const endsWithin = (timeoutMs: number): Promise<boolean> =>
    waitUntil(
      () => !isLive(),
      'the owned Node test process group to end',
      timeoutMs,
    ).then(
      () => true,
      (error: unknown) => {
        // Only the bound's end says a member is still there; a failed look is the caller's to report.
        if (error instanceof WaitTimeoutError) return false
        throw error
      },
    )
  for (const name of ['SIGTERM', 'SIGKILL'] as const) {
    signal(name)
    if (await endsWithin(NODE_TEST_GROUP_RELEASE_MS)) return true
  }
  return false
}

/**
 * Ends the reading of an exited owned test's output within its own bound, so neither its result nor its release waits on output pipes: they close at once unless a process the test started still holds them. Such a descendant is ended after {@link NODE_TEST_OUTPUT_DRAIN_MS} as the release ends it ({@link endExitedTestGroup}: SIGTERM, then SIGKILL, each only while the owned group, whose leader has exited, is still the test's), and pipes still open one such wait later (a process outside the group holds them) are no longer read; then every delivered chunk settles.
 * Why it exists: a helper the test started may inherit its stdout or stderr and outlive it, and the child's `close` waits for that helper, so a result read at `close` would wait until the run's deadline and the report would be removed unread (Cycle 0156 /gstack-ship pass 1).
 * Called by {@link launchNodeTest}'s `result`, `waitForExit` and `close`, once the test's exit event fired.
 * @param child - The exited test process.
 * @param closed - Settles at the child's `close`: its exit and the end of both pipes.
 * @param capture - The process's output capture, whose deliveries are awaited.
 * @param group - The test's process group ({@link ownedTestGroup}); none when the process never started.
 * @returns The id of the test's process group when the drain had to end what was left of it and could not confirm that it ended (a member outlived SIGKILL, or a signal or look failed); `undefined` otherwise.
 * @example await drainExitedTestOutput(child, exit, capture, group) // => undefined at once after a plain exit, and within about twice NODE_TEST_OUTPUT_DRAIN_MS while a helper that ends at SIGTERM holds stderr
 */
async function drainExitedTestOutput(
  child: ChildProcess,
  closed: Promise<void>,
  capture: ProcessOutputCapture,
  group: OwnedTestGroup | undefined,
): Promise<number | undefined> {
  const closesWithin = (timeoutMs: number): Promise<boolean> =>
    awaitResponse(closed, 'owned Node test output', undefined, timeoutMs).then(
      () => true,
      () => false,
    )
  let unendedGroup: number | undefined
  if (!(await closesWithin(NODE_TEST_OUTPUT_DRAIN_MS))) {
    // A member left in the group is the test's own descendant, ended as the release ends it; a signal or look that fails leaves the group's end unconfirmed.
    const ended = await group?.end().catch(() => false)
    if (ended === false) unendedGroup = group?.id
    // A process outside the group can hold the pipes for good, so their reading ends here; each channel then finishes at its close.
    if (!(await closesWithin(NODE_TEST_OUTPUT_DRAIN_MS))) {
      child.stdout?.destroy()
      child.stderr?.destroy()
      await closesWithin(NODE_TEST_OUTPUT_DRAIN_MS)
    }
  }
  await capture.settled()
  return unendedGroup
}

/**
 * Starts exactly the sealed test file in an owned process group, before native debugger attachment: a Vitest file in its Vitest root, or a `bun test` file in its working folder. Called by the Node test runtime ({@link OwnedNodeTestRun}) after source verification.
 * Its output, on both runners, reaches `onOutput`, `output()` and the result with the launch's private roots hidden and without the inspector's own lines (the live debugger's `ws://` address among them); the attach still reads the endpoint from the raw announcement.
 * @param launch - Checked program and argv, the folder it runs in, the plan's facts the start journals and the private roots its output must not carry: a Vitest launch, or a Bun launch with its hold token.
 * @param node - External Node executable; a Bun launch runs the learner's Bun instead.
 * @param record - Bounded process event sink.
 * @param onOutput - Receives each stamped chunk at once, in arrival order; its promise settles when the chunk is durable.
 * @returns The owned process: its pid and group, its output, its inspector announcement, its result and its release.
 * @example const testRun = await launchNodeTest({ ...launch, privateRoots }, '/usr/bin/node', record); await testRun.inspectorEndpoint(signal)
 */
export async function launchNodeTest(
  launch: OwnedTestLaunch,
  node: string,
  record: (type: string, detail?: unknown) => unknown,
  onOutput?: (event: NodeTestOutputEvent) => void | Promise<void>,
) {
  const started = process.hrtime.bigint()
  const command =
    launch.runner === 'bun-test'
      ? bunTestCommand(launch)
      : await vitestTestCommand(launch, node)
  // The owned test receives basic process settings without inheriting unrelated account credentials, exactly as its file-listing preflight did.
  const child = spawn(command.program, command.args, {
    cwd: command.cwd,
    env: command.environment,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let closing: Promise<void> | undefined
  // Each channel is redacted before the 32 KiB tail and the 4,096-character event split, so a secret never reaches either; the inspector's own lines are left out and the private roots hidden before that.
  const watched = watchOwnedProcess(child, {
    startedAt: started,
    onOutput,
    // Output beyond the durable history's capacity can never be saved; fail capture instead of buffering it behind slow history writes.
    pendingLimitBytes: NODE_TEST_HISTORY_LIMIT_BYTES,
    overflowMessage:
      'Node test output capture failed: output outpaced its durable history beyond the history size limit.',
    failurePrefix: 'Node test output capture failed',
    // The inspector's address names the live debugger's endpoint: the attach reads it from the raw announcement, and no event or kept output carries it.
    dropInspectorLines: true,
    ...(launch.privateRoots ? { privateRoots: launch.privateRoots } : {}),
  })
  // The exit event tells the test's end; `exit` (the close) also waits for the output pipes, which only the drain reads to their end.
  const { exit, exitEvent, exitFact, failure, capture } = watched
  const group =
    child.pid === undefined
      ? undefined
      : ownedTestGroup(child.pid, () => exitFact() !== undefined)
  // Looked at right after the leader's exit is reaped: a group gone by then is never signalled, however late the release comes. A failed look is left to the drain's and the release's own looks, which report it.
  void exitEvent.then(() => group?.isLive()).catch(() => undefined)
  record('node-test.started', {
    pid: child.pid,
    ...command.journal,
    secretEnvironmentInherited: false,
  })
  return {
    pid: child.pid,
    processGroup: child.pid,
    elapsedMs: () =>
      Number(process.hrtime.bigint() - started) / NANOSECONDS_PER_MILLISECOND,
    output: () => capture.tail(),
    /**
     * Waits for the launched test command's actual exit, then seals its output result once the output drained ({@link drainExitedTestOutput}); the final continuation's result, which the run reads its test report after.
     * The exit is the process's `exit` event, not its `close`: a helper the test started that still holds the output pipes holds neither the exit nor the result. Such a helper left in the test's process group is ended before the result comes, and a result never comes while the drain could not confirm that the group ended.
     * @param signal - The run's cancellation.
     * @returns The exit code or signal and the bounded, redacted output tail.
     * @throws When the run is cancelled, the run deadline passes before the exit, the output capture failed, or a process the test started outlived the drain's SIGTERM and SIGKILL (the error names the process group).
     * @example const result = await testRun.result(signal) // => { exitCode: 0, signal: null, output: ' 1 pass\n' }
     */
    async result(signal: AbortSignal): Promise<{
      exitCode: number | null
      signal: NodeJS.Signals | null
      output: string
    }> {
      // The rest of the test file runs after the final continuation, so only cancellation and the owned run deadline bound its exit.
      const ended = await awaitResponse(
        exitEvent,
        'owned Node test result',
        signal,
        REPOSITORY_RUN_TIMEOUT_MS,
      )
      const unendedGroup = await drainExitedTestOutput(
        child,
        exit,
        capture,
        group,
      )
      const captureFailure = failure()
      if (captureFailure) throw captureFailure
      // A process the test started may still hold a port or change test state: the run reports it instead of a result.
      if (unendedGroup !== undefined)
        throw new Error(
          `The test process exited, but Codebook could not confirm that its process group ${unendedGroup} ended after SIGTERM and SIGKILL, so a process the test started may still run, and the test's result is not reported. Once that process has ended, codebook_stop releases the run.`,
        )
      return {
        exitCode: ended.exitCode,
        signal: ended.signal,
        output: capture.tail(),
      }
    },
    /**
     * Reports how the process ended once its `exit` event fires within `timeoutMs`, after its output drained ({@link drainExitedTestOutput}), so a report read next sees what the test printed; used to explain a debugger session that ended before a declared stop and, with no wait, to look whether the test exited while the debugger attaches.
     * The run fails and releases next, so a process group the drain could not confirm ended is the release's to report: it fails while that group is still the test's.
     * @param timeoutMs - How long to wait for the exit.
     * @returns How the process ended, or `undefined` while it is still running.
     * @example await testRun.waitForExit(2_000) // => { exitCode: 0, signal: null }, also while a helper the test started holds stderr open
     */
    async waitForExit(
      timeoutMs: number,
    ): Promise<
      { exitCode: number | null; signal: NodeJS.Signals | null } | undefined
    > {
      let ended: Awaited<typeof exitEvent>
      try {
        ended = await awaitResponse(
          exitEvent,
          'owned Node test exit',
          undefined,
          timeoutMs,
        )
      } catch {
        return undefined
      }
      await drainExitedTestOutput(child, exit, capture, group)
      return { exitCode: ended.exitCode, signal: ended.signal }
    },
    /** Waits for this process's complete Inspector announcement, never guessing an endpoint from a partial chunk. @example await testRun.inspectorEndpoint(signal) */
    async inspectorEndpoint(signal: AbortSignal): Promise<string> {
      return waitUntil(
        () => {
          const ended = failure()
          // The exit event, not the pipes' close: a helper that holds them does not keep an exited test attachable.
          if (ended || exitFact() !== undefined)
            throw (
              ended ??
              new Error(
                `Node test exited before debugger attachment: ${child.exitCode}`,
              )
            )
          const endpoint = readNodeInspectorEndpoint(capture.announcement())
          if (!endpoint) return undefined
          // A Vitest launch reserved its port; a Bun launch's ownership is checked by the debugger's binding (pid, folder, process group).
          if (
            command.inspectorPort !== undefined &&
            Number(new URL(endpoint).port) !== command.inspectorPort
          )
            throw new Error('Node test announced a foreign Inspector port.')
          return endpoint
        },
        'owned Node test inspector announcement',
        INSPECTOR_READY_TIMEOUT_MS,
        signal,
      )
    },
    /** Releases the entire owned test process group, including a paused worker, after success or failure, signalling the group only while it is still the test's ({@link ownedTestGroup}): a group that ended after the test exited is never signalled, since another job may hold its id by then; a process outside the group that holds the output pipes holds the release no longer than the output's drain ({@link drainExitedTestOutput}). @example await testRun.close() */
    async close(): Promise<void> {
      const attempt = (closing ??= (async () => {
        if (!group) {
          await exit
          await capture.settled()
          return
        }
        // A group whose exited members macOS has not reaped yet answers EPERM; both utilities wait for it instead of failing the release.
        group.signal('SIGTERM')
        const waitForRelease = async (): Promise<void> => {
          // The leader's exit event: what holds its pipes is the drain's to deal with, below.
          await awaitResponse(
            exitEvent,
            'owned Node test exit',
            undefined,
            SHUTDOWN_TIMEOUT_MS,
          )
          await waitUntil(
            () => !group.isLive(),
            'owned Node test process group exit',
            SHUTDOWN_TIMEOUT_MS,
          )
        }
        // A test worker may outlive the launcher, so escalation covers its whole owned group.
        try {
          await waitForRelease()
        } catch {
          group.signal('SIGKILL')
          await waitForRelease()
        }
        await drainExitedTestOutput(child, exit, capture, group)
        record('node-test.closed', {
          pid: child.pid,
          exitCode: child.exitCode,
          signal: child.signalCode,
        })
      })())
      // Keep a finished release, while a later close retries a failed signal or exit check instead of replaying its rejection.
      try {
        await attempt
      } catch (cause) {
        if (closing === attempt) closing = undefined
        throw cause
      }
    },
  }
}
