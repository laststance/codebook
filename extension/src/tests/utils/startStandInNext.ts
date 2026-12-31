import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { launchDevelopmentServer } from '../../utils/launchDevelopmentServer'

import { endProcessesAfter } from './endProcessesAfter'
import { freeLoopbackPort } from './freeLoopbackPort'
import { removeTestFolder } from './removeTestFolder'

/**
 * Starts a script in a new project folder the way a run starts Next: by the real launcher, with Next's own arguments.
 * Called by the tests of what a run does around a Next server.
 * @param context - The test, whose end ends the process and removes the folder.
 * @param script - CommonJS code that finds the run's port in `port`.
 * @param prepare - Fills the project folder before the start.
 * @returns The server's handle and the project folder.
 * @example const { app } = await startStandInNext(context, 'setInterval(() => {}, 1000)')
 */
export async function startStandInNext(
  context: TestContext,
  script: string,
  prepare: (project: string) => Promise<void> = async () => undefined,
) {
  const project = await mkdtemp(join(tmpdir(), 'codebook-stand-in-next-'))
  context.after(() => removeTestFolder(project))
  const port = await freeLoopbackPort()
  const executable = join(project, 'next.cjs')
  await writeFile(executable, `const port = ${port}\n${script}`)
  await prepare(project)
  const app = launchDevelopmentServer(
    project,
    process.execPath,
    () => undefined,
    false,
    port,
    undefined,
    undefined,
    executable,
  )
  const pids = (): number[] => (app.pid === undefined ? [] : [app.pid])
  endProcessesAfter(context, pids, { group: true, held: pids })
  return { app, project }
}
