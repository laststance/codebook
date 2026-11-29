import { execFile, spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

import {
  PACKAGE_COMMAND_OUTPUT_BYTES,
  PACKAGE_COMMAND_TIMEOUT_MS,
  PACKAGE_COMMAND_EXIT_TIMEOUT_MS,
  PACKAGE_COMMAND_EXIT_POLL_MS,
  PACKAGE_PROCESS_TABLE_READ_TIMEOUT_MS,
  PROCESS_ID_MAX,
  SIGNALLED_PROCESS_GROUP_ID_MIN,
} from './packageConstants.mjs'

const execFileAsync = promisify(execFile)

/**
 * Says whether a number `ps` printed as a process group id names a group the package command can stop; called by {@link trackPackageGroups} for every group it is about to keep, so that the stop step of {@link runPackageCommand}, which signals the kept groups, never gets an id it cannot signal.
 * `ps` prints the group id of a process it could not read (one that is going away) as 4294967295, a -1 read as unsigned. `process.kill` refuses such a number with an argument error that is no `ESRCH`, which ended a finished package command as a failure.
 * @param groupId - The third column of one `ps` line as a number; `NaN` for a column that is no number.
 * @returns `true` for a whole number from {@link SIGNALLED_PROCESS_GROUP_ID_MIN} to {@link PROCESS_ID_MAX}; `false` for 0, 1, a negative number, a fraction, `NaN` and a number above what a process id can be.
 * @example
 * isSignalledGroupId(48213)      // => true
 * isSignalledGroupId(4294967295) // => false
 * isSignalledGroupId(1)          // => false
 */
function isSignalledGroupId(groupId) {
  return (
    Number.isInteger(groupId) &&
    groupId >= SIGNALLED_PROCESS_GROUP_ID_MIN &&
    groupId <= PROCESS_ID_MAX
  )
}

/** Finds process groups reached from a package leader before an exited parent can orphan its children. @example await inspectOwnedGroups(1234, new Set([1234])) */
async function inspectOwnedGroups(leaderPid, ownedPids) {
  const { stdout } = await execFileAsync(
    'ps',
    ['-axo', 'pid=,ppid=,pgid=,stat='],
    {
      maxBuffer: 4 * 1024 * 1024,
      // A read that never answers is ended and fails: the command then signals the groups it knows and reports that it could not read the table.
      timeout: PACKAGE_PROCESS_TABLE_READ_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    },
  )
  const entries = stdout
    .trim()
    .split('\n')
    .map((line) => {
      const [pid, parentPid, groupPid, state] = line.trim().split(/\s+/)
      return {
        pid: Number(pid),
        parentPid: Number(parentPid),
        groupPid: Number(groupPid),
        state,
      }
    })
  ownedPids.add(leaderPid)
  // Revisit the table until children of newly discovered descendants are included.
  let changed
  do {
    changed = false
    for (const entry of entries) {
      if (!ownedPids.has(entry.parentPid) || ownedPids.has(entry.pid)) continue
      ownedPids.add(entry.pid)
      changed = true
    }
  } while (changed)
  return entries
}

/** Tracks a detached package tree while pnpm can move its lifecycle scripts into a new process group. @example const tracker = trackPackageGroups(child.pid) */
function trackPackageGroups(leaderPid) {
  const ownedPids = new Set([leaderPid])
  const groups = new Set([leaderPid])
  let pending = Promise.resolve()
  let stopped = false
  let inspectionFailure
  // Reads the process table once and keeps the group of every process reached from the leader.
  const inspect = async () => {
    const entries = await inspectOwnedGroups(leaderPid, ownedPids)
    // Only an id that names a group is kept: the stop step signals every kept group.
    for (const entry of entries)
      if (ownedPids.has(entry.pid) && isSignalledGroupId(entry.groupPid))
        groups.add(entry.groupPid)
  }
  const sample = async () => {
    if (!stopped) await inspect()
  }
  const recordFailure = (error) => {
    inspectionFailure ??= error
  }
  const timer = setInterval(() => {
    pending = pending.then(sample).catch(recordFailure)
  }, 10)
  pending = pending.then(sample).catch(recordFailure)
  return {
    async stop() {
      stopped = true
      clearInterval(timer)
      await pending
      // The read that was under way may have begun before the newest descendants existed: on a loaded machine one read takes longer than a lifecycle script needs to start a process group of its own. One more read follows it, with every process the earlier reads listed counted as the command's, so every descendant still reached from them is known before the groups are signalled.
      await inspect().catch(recordFailure)
      return { groups, inspectionFailure }
    },
  }
}

/**
 * Sends SIGKILL to a whole process group; called by {@link runPackageCommand} for every group its command reached.
 * A group that is gone answers ESRCH. A group that holds only processes that can no longer be signalled answers EPERM: on macOS a group whose processes have all ended and wait to be reaped (zombies) does. Neither is a failure here: the wait that follows reads the process table and tells whether a process of the group still runs.
 * @param group - The process group id.
 * @throws Any other error of the signal.
 * @example
 * killGroup(48213)
 */
function killGroup(group) {
  try {
    process.kill(-group, 'SIGKILL')
  } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error
  }
}

/**
 * Reads the process table once and says whether a process group still holds a process that runs; called by {@link runPackageCommand} while it waits for the groups it signalled.
 * A process that has ended and only waits to be reaped (a zombie) does not count: it runs nothing and holds no file open.
 * @param group - The process group id.
 * @returns `true` while a process of the group that is no zombie is listed.
 * @example
 * await groupStillRuns(48213) // => false once only zombies are left
 */
async function groupStillRuns(group) {
  const entries = await inspectOwnedGroups(group, new Set())
  return entries.some(
    (entry) => entry.groupPid === group && !entry.state.startsWith('Z'),
  )
}

/** Runs literal package tools and retires their owned POSIX process group before the pipeline resumes. @example await runPackageCommand('pnpm', ['build'], extensionRoot) */
export async function runPackageCommand(executable, arguments_, cwd) {
  if (process.platform === 'win32')
    throw new Error(
      'Package builds require POSIX process-group cleanup; Windows builds are unsupported.',
    )
  let interruption
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']
  let rejectInterrupted
  const interrupted = new Promise((_, reject) => {
    rejectInterrupted = reject
  })
  const handlers = signals.map((signal) => [
    signal,
    () => {
      interruption ??= Object.assign(
        new Error(`Package command interrupted by ${signal}.`),
        { code: 'ABORT_ERR', signal },
      )
      rejectInterrupted(interruption)
    },
  ])
  // Subscribe before spawn; repeated signals remain handled until the owned group has been retired.
  for (const [signal, handler] of handlers) process.on(signal, handler)
  try {
    // execFile does not forward detached; spawn establishes the group whose lifetime this helper owns.
    const child = spawn(executable, arguments_, {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const tracker = child.pid ? trackPackageGroups(child.pid) : null
    const chunks = { stdout: [], stderr: [] }
    // Drain both pipes concurrently, retaining at most the existing limit for each diagnostic channel.
    const readers = ['stdout', 'stderr'].map(async (channel) => {
      // Descriptor exhaustion can reject spawn before pipes exist; preserve its original error event.
      const stream = child[channel]
      if (!stream) return
      let bytes = 0
      for await (const chunk of stream) {
        chunks[channel].push(
          chunk.subarray(0, Math.max(0, PACKAGE_COMMAND_OUTPUT_BYTES - bytes)),
        )
        bytes += chunk.length
        if (bytes > PACKAGE_COMMAND_OUTPUT_BYTES)
          throw Object.assign(
            new Error(`${channel} maxBuffer length exceeded`),
            { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' },
          )
      }
    })
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject)
      // Detect leader failure before inherited descendant pipes can postpone the close event.
      child.once('exit', (code, signal) => {
        if (code !== 0 || signal !== null)
          reject(
            Object.assign(
              new Error(
                `Package command failed: ${executable} (${signal ?? code})`,
              ),
              { code, signal },
            ),
          )
      })
      child.once('close', resolve)
    })
    let timer, failure, cleanupFailure
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            Object.assign(
              new Error('Package command exceeded its time limit.'),
              { code: 'ETIMEDOUT' },
            ),
          ),
        PACKAGE_COMMAND_TIMEOUT_MS,
      )
    })
    try {
      await Promise.race([
        Promise.all([closed, ...readers]),
        deadline,
        interrupted,
      ])
    } catch (error) {
      failure = error
    } finally {
      clearTimeout(timer)
    }
    try {
      const { groups, inspectionFailure } = (await tracker?.stop()) ?? {
        groups: new Set(),
        inspectionFailure: undefined,
      }
      if (child.pid) {
        // A failed pnpm leader can leave compilers writing; stop its separate group before returning either outcome.
        for (const group of groups) if (group !== child.pid) killGroup(group)
        killGroup(child.pid)
        const cleanupDeadline = Date.now() + PACKAGE_COMMAND_EXIT_TIMEOUT_MS
        for (;;) {
          try {
            process.kill(-child.pid, 0)
          } catch (error) {
            if (error.code === 'ESRCH') break
            if (error.code !== 'EPERM') throw error
            // EPERM: the group holds only processes that cannot be signalled, which on macOS are zombies. The process table tells whether one of them still runs.
            if (!(await groupStillRuns(child.pid))) break
          }
          if (Date.now() >= cleanupDeadline)
            throw new Error(
              'Package process group did not exit before cleanup deadline.',
            )
          await delay(PACKAGE_COMMAND_EXIT_POLL_MS)
        }
        for (const group of groups) {
          if (group === child.pid) continue
          const groupDeadline = Date.now() + PACKAGE_COMMAND_EXIT_TIMEOUT_MS
          for (;;) {
            if (!(await groupStillRuns(group))) break
            if (Date.now() >= groupDeadline)
              throw new Error(
                'Package descendant process group did not exit before cleanup deadline.',
              )
            await delay(PACKAGE_COMMAND_EXIT_POLL_MS)
          }
        }
        if (inspectionFailure)
          throw new Error(
            'Package descendants could not be inspected reliably.',
            { cause: inspectionFailure },
          )
      }
    } catch (cleanupError) {
      cleanupFailure = cleanupError
    }
    // Close owned pipes even when an escaped or unkillable process retains an inherited descriptor.
    child.stdout?.destroy()
    child.stderr?.destroy()
    await Promise.allSettled(readers)
    const result = {
      stdout: Buffer.concat(chunks.stdout).toString('utf8'),
      stderr: Buffer.concat(chunks.stderr).toString('utf8'),
    }
    failure ??= interruption
    // Settle diagnostics after cleanup and pipe draining so a late owned-phase signal keeps its identity.
    if (cleanupFailure)
      failure = failure
        ? Object.assign(
            new AggregateError(
              [failure, cleanupFailure],
              'Package command failed and owned process cleanup could not be confirmed.',
            ),
            { code: failure.code, signal: failure.signal },
          )
        : cleanupFailure
    if (failure) throw Object.assign(failure, result)
    return result
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler)
    // Let caller finally blocks remove package scratch; terminating this process here would bypass them.
  }
}
