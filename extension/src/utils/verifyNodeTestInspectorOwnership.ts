import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { promisify } from 'node:util'

import { z } from 'zod'

import type { Cdp } from '../runtimeSupport/cdp'

import { psProgramPath } from './psProgramPath'

const inspectorIdentitySchema = z.strictObject({
  pid: z.number().int().positive(),
  cwd: z.string().min(1),
})

/**
 * The refusal of a Node test Inspector whose process is in the owned process group but runs in another folder than the one the owned test was started in: a definite answer about the launched process, unlike a read that failed.
 * Why it exists: a binding whose test process has no entry pause to hold it (a Bun test, whose file loads while the debugger attaches) learns from it that the process changed its folder and that asking again finds the same folder, so it can end the run at once; it keeps the message of every folder refusal, so a binding that asks again (a Vitest worker, a Node server, an API server) reads it as before.
 * Thrown by {@link verifyNodeTestInspectorOwnership}; the Bun binding of {@link OwnedNodeTestRun} reads {@link NodeTestInspectorFolderError.workingFolder}.
 * @example
 * new NodeTestInspectorFolderError('/repo/packages/app/test/fixtures').workingFolder // => '/repo/packages/app/test/fixtures'
 */
export class NodeTestInspectorFolderError extends Error {
  /**
   * @param workingFolder - The real path of the folder the Inspector's process runs in.
   */
  constructor(readonly workingFolder: string) {
    super('Node test Inspector belongs to a different repository.')
  }
}

/**
 * Binds an owned process's Inspector to its launch before debugger control: the process must be in the owned process group and run in the folder it was started in.
 * The process group is checked before the folder, so a folder refusal ({@link NodeTestInspectorFolderError}) always names a process of the owned launch, an answer a binding without an entry pause can end on.
 * Called by {@link bindOwnedNodeTestDebugSession} (a Vitest worker, a Bun test, a Node server) and by the owned API server's inspector check, after the Inspector's loopback announcement.
 * @param inspector - Connected Inspector protocol.
 * @param workingDirectory - Canonical folder the owned process was started in: a Vitest test's Vitest root (the opened checkout in root mode; a worker inherits it as its `process.cwd()`), a Bun test's working folder, or a server's package root.
 * @param processGroup - Owned detached launch group.
 * @param signal - Preparation cancellation.
 * @param assertRunning - Current process ownership check.
 * @returns The process's pid, the owned group and the process's real working folder.
 * @throws A {@link NodeTestInspectorFolderError} when the process is in the owned group but runs in another folder; an `Error` when its identity cannot be read or it is in another process group.
 * @example await verifyNodeTestInspectorOwnership(cdp, launch.vitestRoot, launch.processGroup!, signal, assertRunning) // => { pid: 4343, processGroup: 4343, workspace: '/repo' }
 */
export async function verifyNodeTestInspectorOwnership(
  inspector: Pick<Cdp, 'request'>,
  workingDirectory: string,
  processGroup: number,
  signal: AbortSignal,
  assertRunning: () => void,
) {
  signal.throwIfAborted()
  assertRunning()
  if (!Number.isSafeInteger(processGroup) || processGroup <= 0)
    throw new Error('Owned Node test process group is unavailable.')
  const response = await inspector.request('Runtime.evaluate', {
    expression: '({pid:process.pid,cwd:process.cwd()})',
    returnByValue: true,
  })
  signal.throwIfAborted()
  assertRunning()
  if (response.exceptionDetails)
    throw new Error('Node test Inspector identity evaluation failed.')
  const identity = inspectorIdentitySchema.parse(response.result.value)
  // ps is started by its absolute path: one of the search path could be the opened repository's own.
  const { stdout } = await promisify(execFile)(
    await psProgramPath('The process group check of the Node test Inspector'),
    ['-o', 'pgid=', '-p', String(identity.pid)],
    { signal, timeout: 5_000 },
  )
  if (!/^\s*\d+\s*$/.test(stdout) || Number(stdout.trim()) !== processGroup)
    throw new Error('Node test Inspector belongs to a different process group.')
  const [actualDirectory, expectedDirectory] = await Promise.all([
    realpath(identity.cwd),
    realpath(workingDirectory),
  ])
  // The process is the owned launch's, so another folder is where it runs now, not a foreign Inspector's answer.
  if (actualDirectory !== expectedDirectory)
    throw new NodeTestInspectorFolderError(actualDirectory)
  signal.throwIfAborted()
  assertRunning()
  // `workspace` names the worker's real working directory, the Vitest root it was started in.
  return { pid: identity.pid, processGroup, workspace: actualDirectory }
}
