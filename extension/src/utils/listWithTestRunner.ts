import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  MILLISECONDS_PER_SECOND,
  VITEST_FILE_LIST_SHUTDOWN_TIMEOUT_MS,
  PROGRAM_RUNNING_TIMEOUT_MS,
  RUNNER_LISTING_ERROR_END_CHARS,
} from '../constants'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { buildNodeTestEnvironment } from './buildNodeTestEnvironment'
import { createTextEnds } from './createTextEnds'
import { isProcessGroupGone } from './isProcessGroupGone'
import { withNodeFirst } from './pathWithNodeFirst'
import { signalProcessGroup } from './signalProcessGroup'

/** A listing that outlived its deadline, told apart from the runner's own failure so that a root claim refuses the start instead of falling back ({@link listVitestForRootClaim}). */
export class RunnerListingDeadlineError extends Error {}
/** A listing the test runner itself ended with an error exit or without a readable answer: the only failure a root claim treats as clean and falls back from ({@link listVitestForRootClaim}); a folder, spawn or file-system failure of Codebook's own is no such failure. */
export class RunnerListingFailedError extends Error {}
/** What a listing left behind when its release failed: the group that may still have a member, the folder that was kept for it, and the release's error as text. `processGroup` is `undefined` when the listing process never started. */
export type RunnerListingReleaseFailure = {
  processGroup: number | undefined
  directory: string
  reason: string
}
/**
 * Runs a failed listing release again: signals the listing's process group while it still has a member, waits until it has ended, then removes the folder that was kept for it; once the group was found ended, later calls only remove the folder.
 * Handed to {@link listWithTestRunner}'s `onReleaseFailed` beside the failure, so whoever owns the run can release the listing at its own stop ({@link releaseRunnerListings}); it throws while the group still cannot be confirmed as ended, and may then be called again.
 * A group found ended gets no signal, since its id may by then name another process's group; a group id the system reuses between the group's end and this probe cannot be told apart, as with any release by group id.
 * @example
 * await retryRelease() // => resolves once the group has ended and its folder is gone
 */
export type RetryRunnerListingRelease = () => Promise<void>

/** What {@link listWithTestRunner} asks: the runner's own program with arguments that make it answer without running a test. */
export type RunnerListingRequest<Answer> = {
  /** The runner's name, for the sentences of a failure. */
  runner: string
  /** What is asked, after "could not", for the sentence of a failure: "list the cited test file". */
  task: string
  /** External Node executable that will also run the test. */
  node: string
  /** The arguments of Node, the program included, given the private file the answer goes to. */
  arguments: (answerFile: string) => string[]
  /** The folder the runner starts in. */
  folder: string
  /** Added to the fixed environment of a test. */
  environment?: (answerFile: string) => Record<string, string>
  /** Whether the runner prints its answer instead of writing the file it is given. */
  answersOnOutput?: true
  /** Reads the answer. @returns `undefined` for a text that holds none. */
  read: (text: string) => Answer | undefined
  /** The run's cancellation. */
  signal: AbortSignal
  /** The listing's deadline; {@link PROGRAM_RUNNING_TIMEOUT_MS} by default. */
  timeoutMs?: number
  /** Told once when the listing's process group could not be confirmed as ended, whatever the listing's own outcome, with a {@link RetryRunnerListingRelease} that runs the release again. */
  onReleaseFailed?: (
    failure: RunnerListingReleaseFailure,
    retryRelease: RetryRunnerListingRelease,
  ) => void
}

/**
 * Asks a project's own test runner a question before a test starts (which files it selects, which configuration it reads, which command it would start), in an owned process group that is confirmed as ended before the answer is used.
 * Called by {@link listVitestTestFiles} for Vitest and by {@link planPackageTestExecution} for Jest and Mocha.
 *
 * @param request - The question.
 * @returns The answer, once the listing's process group is confirmed as ended.
 * @throws The cancellation's reason, before any process starts, when the signal has already aborted. When the runner fails or gives no readable answer (a {@link RunnerListingFailedError}), times out (a {@link RunnerListingDeadlineError}), is cancelled, or cannot be started; that reason is kept also when the release fails. When a listing that finished could not be released, because a signal or a probe was refused or the group did not end within its wait after SIGTERM and SIGKILL, with that failure as the cause: a process of the group may still run, so the test is not started and the listing's folder is kept.
 * @example
 * ```ts
 * await listWithTestRunner({ runner: 'Jest', task: 'list the cited test file', node, arguments: () => [program, '--listTests', '--json'], folder: '/repo', answersOnOutput: true, read: readList, signal })
 * // => ['/repo/src/a.test.ts']
 * ```
 */
export async function listWithTestRunner<Answer>(
  request: RunnerListingRequest<Answer>,
): Promise<Answer> {
  // A run stopped before this listing starts (while the previous listing was released, for example) starts no process.
  request.signal.throwIfAborted()
  const timeoutMs = request.timeoutMs ?? PROGRAM_RUNNING_TIMEOUT_MS
  const deadline = AbortSignal.timeout(timeoutMs)
  const directory = await mkdtemp(
    join(tmpdir(), `codebook-${request.runner.toLowerCase()}-list-`),
  )
  const answerFile = join(directory, 'answer.json')
  /** Ends the listing's process group; a retry passes `onlyWhileRunning`, so a group that has ended since gets no signal. */
  let release: ((onlyWhileRunning?: boolean) => Promise<void>) | undefined
  let listingProcessGroup: number | undefined
  let answer: Answer
  let refusedRelease: Error | undefined
  try {
    const printed = request.answersOnOutput
      ? await open(answerFile, 'w', 0o600)
      : undefined
    const child = spawn(request.node, request.arguments(answerFile), {
      cwd: request.folder,
      env: withNodeFirst(
        {
          ...buildNodeTestEnvironment(),
          ...request.environment?.(answerFile),
        },
        request.node,
      ),
      detached: true,
      stdio: ['ignore', printed?.fd ?? 'ignore', 'pipe'],
    })
    // The child holds its own copy of the file.
    await printed?.close()
    // Cancellation rejects the wait before close; ownership and draining must survive that early rejection.
    const closed = new Promise<void>((resolve) =>
      child.once('close', () => resolve()),
    )
    listingProcessGroup = child.pid
    release = async (onlyWhileRunning = false): Promise<void> => {
      const processGroup = child.pid
      if (processGroup === undefined) {
        await awaitResponse(
          closed,
          `${request.runner} listing exit`,
          undefined,
          VITEST_FILE_LIST_SHUTDOWN_TIMEOUT_MS,
        )
        return
      }
      const drain = async (): Promise<void> => {
        await awaitResponse(
          closed,
          `${request.runner} listing exit`,
          undefined,
          VITEST_FILE_LIST_SHUTDOWN_TIMEOUT_MS,
        )
        await waitUntil(
          () => isProcessGroupGone(processGroup),
          `${request.runner} listing process group exit`,
          VITEST_FILE_LIST_SHUTDOWN_TIMEOUT_MS,
        )
      }
      // A retry may run long after the first release: once the group has ended, its id can name another process's group, which is never signalled. A helper outside the group may still hold the error stream, which then never closes; the group's end is what the release owes.
      if (onlyWhileRunning && isProcessGroupGone(processGroup)) {
        child.stderr?.destroy()
        return
      }
      signalProcessGroup(processGroup, 'SIGTERM')
      // Repository configuration can spawn a helper or intercept SIGTERM; release the complete owned group.
      try {
        await drain()
      } catch {
        signalProcessGroup(processGroup, 'SIGKILL')
        await drain()
      }
    }
    const errorText = createTextEnds(RUNNER_LISTING_ERROR_END_CHARS)
    child.stderr!.setEncoding('utf8')
    child.stderr!.on('data', errorText.add)
    try {
      const [exitCode]: unknown[] = await awaitResponse(
        once(child, 'close'),
        `${request.runner} listing`,
        AbortSignal.any([request.signal, deadline]),
        timeoutMs,
      )
      if (exitCode !== 0)
        throw new RunnerListingFailedError(
          `${request.runner} could not ${request.task} (exit code ${exitCode}): ${errorText.read().trim()}`,
        )
    } catch (error) {
      // The bounded wait reports a generic cancellation; name the run's actual reason instead.
      if (request.signal.aborted) throw request.signal.reason
      if (deadline.aborted)
        throw new RunnerListingDeadlineError(
          `${request.runner} did not ${request.task} within ${timeoutMs / MILLISECONDS_PER_SECOND} seconds.`,
        )
      throw error
    }
    const read = request.read(
      await readFile(answerFile, 'utf8').catch(() => ''),
    )
    if (read === undefined)
      throw new RunnerListingFailedError(
        `${request.runner} gave no readable answer when Codebook asked it to ${request.task}.`,
      )
    answer = read
  } finally {
    const failedRelease = await (release?.() ?? Promise.resolve()).then(
      () => undefined,
      (error: unknown) => ({ error }),
    )
    // Never remove the listing destination while an owned process may still be writing it.
    if (!failedRelease) await rm(directory, { recursive: true, force: true })
    else {
      const reason = String(failedRelease.error)
      const releaseAgain = release
      /** Set once a retry found the listing's group ended: later retries only remove the folder. */
      const retryState = { groupEnded: false }
      request.onReleaseFailed?.(
        { processGroup: listingProcessGroup, directory, reason },
        async () => {
          // The same release as above, with SIGKILL after SIGTERM while the group still runs. A group once found ended is never probed or signalled again, since by a later retry its id may name another process's group.
          if (!retryState.groupEnded)
            await releaseAgain?.(true).catch((error: unknown) => {
              throw new Error(
                `Codebook still could not confirm that the ${request.runner} listing's process group ${listingProcessGroup} ended (${String(error)}), so a process of that group may still run, and its folder ${directory} is kept. Stop the run again.`,
                { cause: error },
              )
            })
          retryState.groupEnded = true
          // The folder goes only once the group has ended; a removal that fails is tried again by the next retry, without the group.
          await rm(directory, { recursive: true, force: true }).catch(
            (error: unknown) => {
              throw new Error(
                `The ${request.runner} listing's process group ${listingProcessGroup} has ended, but Codebook could not remove its folder ${directory} (${String(error)}). Stop the run again.`,
                { cause: error },
              )
            },
          )
        },
      )
      // A refused signal or probe and a group that did not end within its wait alike leave a member that may still run: a listing that finished is refused.
      refusedRelease = new Error(
        `${request.runner} answered, but Codebook could not end the listing's process group ${listingProcessGroup} (${reason}), so a process of that group may still run. The test was not started, and the listing's folder ${directory} is kept. Start the run again.`,
        { cause: failedRelease.error },
      )
    }
  }
  // Reached only by a listing that finished: its own failure left through the `finally` above and keeps its reason.
  if (refusedRelease) throw refusedRelease
  return answer
}
