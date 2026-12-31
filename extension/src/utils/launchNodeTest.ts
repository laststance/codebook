import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'

import {
  NODE_SERVER_DEBUGGER_DISCONNECT_NOTICE,
  NODE_TEST_GROUP_RELEASE_MS,
  NODE_TEST_HISTORY_LIMIT_BYTES,
  NODE_TEST_OUTPUT_DRAIN_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
} from '../constants'
import {
  NODE_NATIVE_TEST_BOOTSTRAP,
  NODE_NATIVE_TEST_BOOTSTRAP_URL,
  NODE_NATIVE_TEST_REPORTER,
  NODE_NATIVE_TEST_REPORTER_URL,
  NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE,
} from '../nodeTestNativeConstants'
import { PACKAGE_TEST_RUNNER_BOOTSTRAPS } from '../packageTestRunnerConstants'
import { BASELINE_TIER_OFF_PRELOAD } from '../runtimeSupport/baselineTierOffPath'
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
import { createNoticeLineDetector } from './createNoticeLineDetector'
import { isProcessGone } from './isProcessGone'
import { isProcessGroupGone } from './isProcessGroupGone'
import { withNodeFirst } from './pathWithNodeFirst'
import type { PreparedBunTestLaunch } from './prepareBunTestLaunch'
import type { PreparedNodeTestLaunch } from './prepareNodeTestLaunch'
import type { PreparedFollowedTestLaunch } from './preparePackageTestLaunch'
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

/** What {@link launchNodeTest} starts: a sealed Vitest command ({@link prepareNodeTestLaunch}), a sealed `bun test` command ({@link prepareBunTestLaunch}), or a sealed `node --test` command ({@link prepareNodeNativeTestLaunch}), with the private roots its output must not carry. */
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
  | (Pick<
      PreparedFollowedTestLaunch,
      | 'runner'
      | 'workingFolder'
      | 'execution'
      | 'args'
      | 'windowToken'
      | 'report'
    > & { environment?: Record<string, string> })
) & {
  /** The window's private roots (its storage folders, the opened repository, the home folder); hidden statefully in the test's output, across chunk boundaries, before it is delivered, journaled or kept ({@link captureProcessOutput}). */
  privateRoots?: CauseRoots
  /** Called once when Node writes `Waiting for the debugger to disconnect` on raw stderr so an `--inspect-brk` `node --test` caller can detach its debugger and let the finished process exit cleanly. */
  onDebuggerDisconnectNotice?: () => void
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
 * Builds the process of a `bun test` launch: the learner's Bun with the sealed arguments in the working folder, as the package's own `bun test` runs from it, with the run's hold token beside the fixed test environment; the token never reaches the journal, and {@link launchNodeTest} masks it in the test's output.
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
 * Builds the process of a launch that Codebook follows with a preload (`node --test`, Jest or Mocha): external Node with reserved `--inspect-brk=127.0.0.1:<port>` and per-run random window token in the restricted test environment (omitted from the journal and masked from output).
 * Called by {@link buildOwnedTestCommand}.
 *
 * @param launch - Sealed launch command.
 * @param node - External Node 24+ executable.
 * @returns Spawn command, reserved inspector port, and sanitized journal fields.
 * @throws When the sealed arguments do not hold a single `--inspect-brk=127.0.0.1:0` placeholder.
 * @example await followedTestCommand(launch, '/usr/bin/node')
 */
async function followedTestCommand(
  launch: Extract<OwnedTestLaunch, { windowToken: string }>,
  node: string,
): Promise<OwnedTestCommand> {
  const port = await availableInspectorPort()
  const boundFlag = `--inspect-brk=127.0.0.1:${port}`
  const args = launch.args.map((argument) =>
    argument === '--inspect-brk=127.0.0.1:0' ? boundFlag : argument,
  )
  if (args.filter((argument) => argument === boundFlag).length !== 1)
    throw new Error('The test launch has no single Inspector pause.')
  return {
    program: node,
    args,
    cwd: launch.workingFolder,
    environment: {
      ...buildNodeTestEnvironment(),
      ...launch.environment,
      [NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE]: launch.windowToken,
    },
    inspectorPort: port,
    journal: {
      port,
      program: node,
      args,
      cwd: launch.workingFolder,
      runner: launch.execution.runner,
      workingFolder: launch.execution.workingFolder,
    },
  }
}

/**
 * Dispatches command construction by the launch's runner.
 * Called by {@link launchNodeTest}.
 *
 * @param launch - Sealed owned test launch.
 * @param node - External Node executable (unused for Bun).
 * @returns Spawn command and journal metadata.
 * @example await buildOwnedTestCommand(launch, node)
 */
async function buildOwnedTestCommand(
  launch: OwnedTestLaunch,
  node: string,
): Promise<OwnedTestCommand> {
  if (launch.runner === 'bun-test') return bunTestCommand(launch)
  if ('windowToken' in launch) return followedTestCommand(launch, node)
  return vitestTestCommand(launch, node)
}

/**
 * Returns fixed secret/internal values to mask statefully across stdout/stderr output chunks for the given runner.
 * Called by {@link launchNodeTest}.
 *
 * @param launch - Sealed owned test launch.
 * @returns Array of fixed values to mask, or `undefined` when none apply.
 * @example fixedMaskValuesOf(launch)
 */
function fixedMaskValuesOf(launch: OwnedTestLaunch): string[] | undefined {
  if (launch.runner === 'bun-test') return [launch.holdToken]
  if ('windowToken' in launch)
    return [
      launch.windowToken,
      launch.report.file,
      launch.report.directory,
      BASELINE_TIER_OFF_PRELOAD,
      ...Object.values(PACKAGE_TEST_RUNNER_BOOTSTRAPS),
      NODE_NATIVE_TEST_BOOTSTRAP_URL,
      NODE_NATIVE_TEST_BOOTSTRAP,
      NODE_NATIVE_TEST_REPORTER_URL,
      NODE_NATIVE_TEST_REPORTER,
    ]
  return undefined
}

/**
 * Tells whether a process group of an exited owned test's number still has a member while no process holds that number, from the system's answers alone: what the test's own group looks like once its leader's exit was reaped and a process the test started still runs.
 * A number that names a process group is given to no new process while that group has a member, so right at the leader's exit such a group is the test's, and a process that holds the number means the test's group ended and the number was given anew. Only the cleanup that looks at the group again and again from that exit on ({@link endExitedTestGroup}) takes the answer for the test's group; the release's later look (`close`) takes it only as a group that may still hold what that cleanup left, and signals nothing.
 * @param processGroup - The group id: the pid of the detached leader, whose exit was reaped.
 * @returns
 * - `true` while a group of that number has a member, alive or exited and not reaped yet, and no process holds the number
 * - `false` once no group of that number is there, or once a process holds the number
 * @throws What {@link isProcessGroupGone} throws: a failed look other than "no such group" and macOS's answer for members not reaped yet.
 * @example
 * isExitedGroupLeft(4242) // => true while a helper the exited test started runs in its group; false once it ended, or once a new process got the number 4242
 */
function isExitedGroupLeft(processGroup: number): boolean {
  return isProcessGone(processGroup) && !isProcessGroupGone(processGroup)
}

/**
 * Ends what is left of an owned test's process group at its leader's exit, while the group is provably the test's: still there right at the exit, it is the test's, and it stays the test's only while every look since, one each {@link POLL_INTERVAL_MS}, found it there ({@link isExitedGroupLeft}). What is left may end by itself within {@link NODE_TEST_OUTPUT_DRAIN_MS}; then it gets SIGTERM, then SIGKILL {@link NODE_TEST_GROUP_RELEASE_MS} later, each sent right after a look found the group there and followed by a wait of that bound for its end. Once the group was seen gone, or the wait after SIGKILL ended with a member there, nothing signals its number again, since by then that number may name another job's group.
 * Why it exists: a process the test started may outlive the test and hold a port or change test state, whether or not it holds the test's output pipes (a server started in the background with its output ignored lets them close), and a look at the number long after the exit cannot tell the test's group from another job's group that took the number once the test's had ended (Cycle 0156 /gstack-ship passes 2 and 3).
 * Called once by {@link ownedTestGroup}, right at the leader's `exit` event; {@link launchNodeTest}'s `result`, its output's drain ({@link drainExitedTestOutput}) and its release (`close`) wait for its outcome.
 * @param processGroup - The group id: the pid of the detached leader, whose exit was just reaped.
 * @returns
 * - `true` once the group was seen gone, at the first look when nothing of it was left at the exit
 * - `false` while a member is still there one bound after SIGKILL
 * @throws A failed signal or look ({@link signalProcessGroup}, {@link isProcessGroupGone}); {@link ownedTestGroup} takes it as a group whose end it could not confirm.
 * @example await endExitedTestGroup(4242) // => true once SIGTERM ended a background server the exited test left in its group
 */
async function endExitedTestGroup(processGroup: number): Promise<boolean> {
  const endsWithin = (timeoutMs: number): Promise<boolean> =>
    waitUntil(
      () => !isExitedGroupLeft(processGroup),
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
  // The first look is right at the exit; what is left may end by itself meanwhile, and every later look keeps the group the test's.
  if (await endsWithin(NODE_TEST_OUTPUT_DRAIN_MS)) return true
  for (const name of ['SIGTERM', 'SIGKILL'] as const) {
    // A wait's last look is up to one interval old at its bound, so the group is looked at right before its signal too.
    if (!isExitedGroupLeft(processGroup)) return true
    signalProcessGroup(processGroup, name)
    if (await endsWithin(NODE_TEST_GROUP_RELEASE_MS)) return true
  }
  return false
}

/** The process group an owned test leads, as {@link ownedTestGroup} follows it: signalled by the release only while its leader has not exited, and after that exit only by the cleanup that starts right then. */
type OwnedTestGroup = {
  /** The group id: the pid of the detached leader. */
  id: number
  /** Sends a signal to the whole group while its leader has not exited, so the leader still holds the group's number; after that exit it sends nothing, since only the cleanup at the exit may signal what is left. */
  signalBeforeExit: (signal: NodeJS.Signals) => void
  /** Settles once the cleanup at the leader's exit ended ({@link endExitedTestGroup}): `true` when the group was seen gone, `false` when a member may still run (it outlived SIGKILL, or a look or a signal failed). */
  endedAtExit: Promise<boolean>
}

/**
 * Follows the process group an owned test leads, so that only what is provably the test's is signalled: the whole group while its leader has not exited, and what is left of it after that exit by the cleanup that starts right then ({@link endExitedTestGroup}), and by nothing later.
 * Why it exists: once the leader's exit is reaped, its number is free again as soon as the group has no member, and another job's process, or a group of another job whose own leader exited, may then hold it; a signal sent by number would end that unrelated job (Cycle 0156 /gstack-ship passes 2 and 3).
 * Called by {@link launchNodeTest} right after `spawn`; its `result`, its output's drain ({@link drainExitedTestOutput}) and its release (`close`) signal and wait through it.
 * @param processGroup - The group id: the pid of the detached leader.
 * @param leaderExit - Settles at the leader's `exit` event, once its exit was reaped.
 * @param hasLeaderExited - Whether that event fired; until then the leader holds the group's number.
 * @returns The group's {@link OwnedTestGroup}; its cleanup starts at the leader's exit, whether or not anything waits for it.
 * @example
 * const group = ownedTestGroup(child.pid, exitEvent, () => exitFact() !== undefined)
 * group.signalBeforeExit('SIGTERM') // signals -4242 only while the test runs
 * await group.endedAtExit // => true once what the exited test left in its group ended
 */
function ownedTestGroup(
  processGroup: number,
  leaderExit: Promise<unknown>,
  hasLeaderExited: () => boolean,
): OwnedTestGroup {
  return {
    id: processGroup,
    signalBeforeExit: (name): void => {
      // After the leader's exit, only the cleanup that has looked at the group since then may signal it.
      if (!hasLeaderExited()) signalProcessGroup(processGroup, name)
    },
    // Started right at the exit, before the number can have moved on; a failed signal or look leaves the group's end unconfirmed.
    endedAtExit: leaderExit
      .then(() => endExitedTestGroup(processGroup))
      .catch(() => false),
  }
}

/**
 * Words why an exited test's result is not reported, and its release fails, while a process the test started may still run in its process group: the cleanup at the test's exit ({@link endExitedTestGroup}) could not confirm that the group ended after SIGTERM and SIGKILL.
 * Called by {@link launchNodeTest}'s `result`, and by its `close` while a group of that number is still there.
 * @param processGroup - The test's process group id.
 * @returns The sentence the run's error, or its stop's error, reads.
 * @example exitedGroupLeftText(4242) // => "The test process exited, but Codebook could not confirm that its process group 4242 ended after SIGTERM and SIGKILL, … Once that process has ended, codebook_stop releases the run."
 */
function exitedGroupLeftText(processGroup: number): string {
  return `The test process exited, but Codebook could not confirm that its process group ${processGroup} ended after SIGTERM and SIGKILL, so a process the test started may still run, and the test's result is not reported. Once that process has ended, codebook_stop releases the run.`
}

/**
 * Ends the reading of an exited owned test's output within its own bound, so neither its result nor its release waits on output pipes: they close at once unless a process the test started still holds them. Pipes still open after {@link NODE_TEST_OUTPUT_DRAIN_MS} wait for the cleanup at the exit ({@link endExitedTestGroup}), which ends a member of the test's process group that holds them, and pipes still open one such wait after that cleanup (a process outside the group holds them) are no longer read; then every delivered chunk settles.
 * Why it exists: a helper the test started may inherit its stdout or stderr and outlive it, and the child's `close` waits for that helper, so a result read at `close` would wait until the run's deadline and the report would be removed unread (Cycle 0156 /gstack-ship pass 1).
 * Called by {@link launchNodeTest}'s `result`, `waitForExit` and `close`, once the test's exit event fired.
 * @param child - The exited test process.
 * @param closed - Settles at the child's `close`: its exit and the end of both pipes.
 * @param capture - The process's output capture, whose deliveries are awaited.
 * @param groupEnded - The outcome of the cleanup at the exit ({@link OwnedTestGroup}); none when the process never started.
 * @example await drainExitedTestOutput(child, exit, capture, group?.endedAtExit) // resolves at once after a plain exit, and about NODE_TEST_OUTPUT_DRAIN_MS after it while a helper that ends at SIGTERM holds stderr
 */
async function drainExitedTestOutput(
  child: ChildProcess,
  closed: Promise<void>,
  capture: ProcessOutputCapture,
  groupEnded: Promise<boolean> | undefined,
): Promise<void> {
  const closesWithin = (timeoutMs: number): Promise<boolean> =>
    awaitResponse(closed, 'owned Node test output', undefined, timeoutMs).then(
      () => true,
      () => false,
    )
  if (!(await closesWithin(NODE_TEST_OUTPUT_DRAIN_MS))) {
    // A member of the test's group that holds the pipes is the cleanup's to end; they close once it ended.
    await groupEnded
    // A process outside the group can hold the pipes for good, so their reading ends here; each channel then finishes at its close.
    if (!(await closesWithin(NODE_TEST_OUTPUT_DRAIN_MS))) {
      child.stdout?.destroy()
      child.stderr?.destroy()
      await closesWithin(NODE_TEST_OUTPUT_DRAIN_MS)
    }
  }
  await capture.settled()
}

/**
 * Starts exactly the sealed test file in an owned process group, before native debugger attachment: a Vitest file in its Vitest root, or a `bun test` file in its working folder. Called by the Node test runtime ({@link OwnedNodeTestRun}) after source verification.
 * Its output, on both runners, reaches `onOutput`, `output()` and the result with the launch's private roots hidden and without the inspector's own lines (the live debugger's `ws://` address among them), and a Bun launch's hold token reads `[masked]` there ({@link createFixedValueMaskStage}); the attach still reads the endpoint from the raw announcement.
 * @param launch - Checked program and argv, the folder it runs in, the plan's facts the start journals and the private roots its output must not carry: a Vitest launch, or a Bun launch with its hold token.
 * @param node - External Node executable; a Bun launch runs the learner's Bun instead.
 * @param record - Bounded process event sink.
 * @param onOutput - Receives each stamped chunk at once, in arrival order; its promise settles when the chunk is durable.
 * @param signal - Optional cancellation signal checked before and after async inspector port reservation so cancelled runs never spawn a test process.
 * @returns The owned process: its pid and group, its output, its inspector announcement, its result and its release.
 * @example const testRun = await launchNodeTest({ ...launch, privateRoots }, '/usr/bin/node', record); await testRun.inspectorEndpoint(signal)
 */
export async function launchNodeTest(
  launch: OwnedTestLaunch,
  node: string,
  record: (type: string, detail?: unknown) => unknown,
  onOutput?: (event: NodeTestOutputEvent) => void | Promise<void>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const started = process.hrtime.bigint()
  const command = await buildOwnedTestCommand(launch, node)
  // Re-check cancellation after async inspector port reservation so an aborted run never spawns a test process.
  signal?.throwIfAborted()
  const fixedValues = fixedMaskValuesOf(launch)
  const disconnectNotice = launch.onDebuggerDisconnectNotice
    ? createNoticeLineDetector(
        NODE_SERVER_DEBUGGER_DISCONNECT_NOTICE,
        launch.onDebuggerDisconnectNotice,
      )
    : undefined
  // The owned test receives basic process settings without inheriting unrelated account credentials, exactly as its file-listing preflight did.
  const child = spawn(command.program, command.args, {
    cwd: command.cwd,
    // Bun runs without a Node of Codebook's.
    env:
      command.program === node
        ? withNodeFirst(command.environment, node)
        : command.environment,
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
    // Per-run hold/window tokens, private report paths, and internal preload paths reach no event and no kept output.
    ...(fixedValues ? { fixedValues } : {}),
    ...(disconnectNotice
      ? {
          onRawText: (channel, text): void => {
            if (channel === 'stderr') disconnectNotice.write(text)
          },
        }
      : {}),
  })
  // The exit event tells the test's end; `exit` (the close) also waits for the output pipes, which only the drain reads to their end.
  const { exit, exitEvent, exitFact, failure, capture } = watched
  // What is left of the group at the leader's exit is ended right then, on every exit, whether or not it holds the output pipes.
  const group =
    child.pid === undefined
      ? undefined
      : ownedTestGroup(child.pid, exitEvent, () => exitFact() !== undefined)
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
     * Waits for the launched test command's actual exit, then seals its output result once the output drained ({@link drainExitedTestOutput}) and what is left of its process group ended ({@link endExitedTestGroup}); the final continuation's result, which the run reads its test report after.
     * The exit is the process's `exit` event, not its `close`: a helper the test started that still holds the output pipes holds neither the exit nor the result. Whatever the test left in its process group is ended before the result comes, whether or not it holds those pipes, and a result never comes while the cleanup at the exit could not confirm that the group ended.
     * The run's cancellation ends the wait at any point, also after the exit while the output drains and that cleanup runs; the drain and the cleanup go on for the release (`close`).
     * @param signal - The run's cancellation.
     * @returns The exit code or signal and the bounded, redacted output tail.
     * @throws `Cancelled owned Node test result` when the run is cancelled, before or after the exit; a timeout when the run deadline passes before the exit, or again before the exited test's output drained; the output capture's failure; or, when a process the test started outlived the exit cleanup's SIGTERM and SIGKILL, an error naming the process group.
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
      // The group's cleanup is awaited also when both pipes closed at the exit: a server the test left in its group with its output ignored still holds its port. A cancellation during the drain or that cleanup rejects as one before the exit does; both go on for the release, which still ends what the test left.
      const groupEnded = await awaitResponse(
        drainExitedTestOutput(child, exit, capture, group?.endedAtExit).then(
          () => group?.endedAtExit,
        ),
        'owned Node test result',
        signal,
        REPOSITORY_RUN_TIMEOUT_MS,
      )
      const captureFailure = failure()
      if (captureFailure) throw captureFailure
      // A process the test started may still hold a port or change test state: the run reports it instead of a result.
      if (group && groupEnded === false)
        throw new Error(exitedGroupLeftText(group.id))
      return {
        exitCode: ended.exitCode,
        signal: ended.signal,
        output: capture.tail(),
      }
    },
    /**
     * Reports how the process ended once its `exit` event fires within `timeoutMs`, after its output drained ({@link drainExitedTestOutput}), so a report read next sees what the test printed; used to explain a debugger session that ended before a declared stop and, with no wait, to look whether the test exited while the debugger attaches.
     * The run fails and releases next, so a process group the cleanup at the exit could not confirm ended is the release's to report: it fails while a group of that number is still there, and signals none of it.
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
      await drainExitedTestOutput(child, exit, capture, group?.endedAtExit)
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
    /** Releases the entire owned test process group, including a paused worker, after success or failure: it signals the group only while the test's leader has not exited ({@link ownedTestGroup}), and leaves what is left after that exit to the cleanup that started at it ({@link endExitedTestGroup}), so a number that may name another job's group by now is never signalled; a process that cleanup could not end fails the release, naming the group, while a group of that number is still there. A process outside the group that holds the output pipes holds the release no longer than the output's drain ({@link drainExitedTestOutput}). @example await testRun.close() */
    async close(): Promise<void> {
      const attempt = (closing ??= (async () => {
        if (!group) {
          await exit
          await capture.settled()
          return
        }
        // A group whose exited members macOS has not reaped yet answers EPERM, which the signal takes as delivered.
        group.signalBeforeExit('SIGTERM')
        // The leader's exit event: what holds its pipes is the drain's to deal with, below.
        const leaderExits = (): Promise<unknown> =>
          awaitResponse(
            exitEvent,
            'owned Node test exit',
            undefined,
            SHUTDOWN_TIMEOUT_MS,
          )
        // A leader that outlives SIGTERM is killed with its whole group, while it still holds the group's number.
        try {
          await leaderExits()
        } catch {
          group.signalBeforeExit('SIGKILL')
          await leaderExits()
        }
        // What the leader left in its group (a worker, a helper) is the exit cleanup's to end: SIGTERM, then SIGKILL.
        const groupEnded = await group.endedAtExit
        await drainExitedTestOutput(child, exit, capture, group.endedAtExit)
        // What that cleanup could not end is reported, never signalled, while a group of its number is still there: by now the number may name another job's group.
        if (!groupEnded && isExitedGroupLeft(group.id))
          throw new Error(exitedGroupLeftText(group.id))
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
