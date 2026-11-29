import { spawn } from 'node:child_process'
import { createServer } from 'node:net'

import {
  NODE_TEST_HISTORY_LIMIT_BYTES,
  REPOSITORY_RUN_TIMEOUT_MS,
} from '../constants'
import { BUN_TEST_HOLD_TOKEN_VARIABLE } from '../runtimeSupport/bunTestHold'
import { NANOSECONDS_PER_MILLISECOND } from '../runtimeSupport/constants'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { buildNodeTestEnvironment } from './buildNodeTestEnvironment'
import type { ProcessOutputEvent } from './captureProcessOutput'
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
  const { exit, hasExited, failure, capture } = watchOwnedProcess(child, {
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
    /** Waits for the launched test command's actual exit before sealing its output result. @example const result = await testRun.result(signal) */
    async result(signal: AbortSignal): Promise<{
      exitCode: number | null
      signal: NodeJS.Signals | null
      output: string
    }> {
      // The rest of the test file runs after the final continuation, so only cancellation and the owned run deadline bound it.
      await awaitResponse(
        exit,
        'owned Node test result',
        signal,
        REPOSITORY_RUN_TIMEOUT_MS,
      )
      await capture.settled()
      const ended = failure()
      if (ended) throw ended
      return {
        exitCode: child.exitCode,
        signal: child.signalCode,
        output: capture.tail(),
      }
    },
    /** Reports how the process ended once it exits within `timeoutMs`, or `undefined` while it is still running. Used to explain a debugger session that ended before its first stop. @example await testRun.waitForExit(2_000) // => { exitCode: 0, signal: null } */
    async waitForExit(
      timeoutMs: number,
    ): Promise<
      { exitCode: number | null; signal: NodeJS.Signals | null } | undefined
    > {
      try {
        await awaitResponse(exit, 'owned Node test exit', undefined, timeoutMs)
      } catch {
        return undefined
      }
      return { exitCode: child.exitCode, signal: child.signalCode }
    },
    /** Waits for this process's complete Inspector announcement, never guessing an endpoint from a partial chunk. @example await testRun.inspectorEndpoint(signal) */
    async inspectorEndpoint(signal: AbortSignal): Promise<string> {
      return waitUntil(
        () => {
          const ended = failure()
          if (ended || hasExited())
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
    /** Releases the entire owned test process group, including a paused worker, after success or failure. @example await testRun.close() */
    async close(): Promise<void> {
      const attempt = (closing ??= (async () => {
        if (!child.pid) {
          await exit
          await capture.settled()
          return
        }
        const processGroup = child.pid
        // A group whose exited members macOS has not reaped yet answers EPERM; both utilities wait for it instead of failing the release.
        signalProcessGroup(processGroup, 'SIGTERM')
        const groupGone = (): boolean => isProcessGroupGone(processGroup)
        const waitForRelease = async (): Promise<void> => {
          await awaitResponse(
            exit,
            'owned Node test exit',
            undefined,
            SHUTDOWN_TIMEOUT_MS,
          )
          await waitUntil(
            groupGone,
            'owned Node test process group exit',
            SHUTDOWN_TIMEOUT_MS,
          )
        }
        // A test worker may outlive the launcher, so escalation covers its whole owned group.
        try {
          await waitForRelease()
        } catch {
          signalProcessGroup(processGroup, 'SIGKILL')
          await waitForRelease()
        }
        await capture.settled()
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
