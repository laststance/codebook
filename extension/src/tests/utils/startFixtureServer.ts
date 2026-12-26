import { spawn } from 'node:child_process'
import { copyFile, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { isProcessGroupGone } from '../../utils/isProcessGroupGone'

import { removeTestFolder } from './removeTestFolder'

/** The test-only HTTP server as compiled beside the tests; it never ships. */
const FIXTURE_SERVER = join(__dirname, '../fixtures/node-server/server.js')

/** A fixture server started for one test. */
export type StartedFixtureServer = {
  pid: number
  /** The group the fixture leads (it is started detached). */
  processGroup: number
  port: number
  /** The fixture's working folder (realpath). */
  workspace: string
}

/**
 * Says whether a loopback address accepts a connection on the port now.
 * @param host - The address.
 * @param port - The port.
 * @returns `true` when it accepts.
 * @example await accepts('127.0.0.1', 4100) // => true
 */
function accepts(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

/**
 * Reads the port of the fixture's own `fixture listening on <host>:<port>` line in what it printed so far.
 * Why: the fixture prints that line only once its own bind succeeded (in `fork` mode its child prints it, on the same output), so the port it names is the fixture's and no other process answers there. Called by {@link startFixtureServer} on each chunk of the fixture's output, and by the launcher tests on what the launched fixture printed.
 * @param output - What the fixture printed on stdout so far.
 * @param host - The address the fixture listens on.
 * @returns The announced port, or `undefined` while the complete line has not arrived.
 * @example
 * announcedPort('fixture listening on 127.0.0.1:53811\n', '127.0.0.1') // => 53811
 * announcedPort('fixture listening on 127.0.0.1:538', '127.0.0.1')     // => undefined
 */
export function announcedPort(
  output: string,
  host: string,
): number | undefined {
  const prefix = `fixture listening on ${host}:`
  const start = output.indexOf(prefix)
  if (start < 0) return undefined
  // Only a complete line counts: a port cut at a chunk boundary is not read yet.
  const digits = /^(\d+)\r?\n/.exec(output.slice(start + prefix.length))
  return digits ? Number(digits[1]) : undefined
}

/**
 * Starts the test-only fixture server in its own folder and process group on port 0, waits for its own line naming the port the system picked, and ends its whole group (and checks it is gone) when the test ends.
 * Why port 0: a port probed free and written into the settings can be taken by another test's listener before the fixture's bind; the fixture then exits while the other listener answers the test's requests, as the Bun request-context harness met on Linux CI (Cycle 0155). The port the fixture's own line names is held by the fixture.
 * @param context - The test.
 * @param settings - The fixture's settings: `host` (`127.0.0.1` by default) and `mode` (`listen` by default; `fork` makes a child listen).
 * @returns The started server's identity, with the port the fixture (or its `fork` child) listens on.
 * @throws When the fixture cannot be spawned, ends before it listens, or names no port within 15 s.
 * @example const server = await startFixtureServer(t, { mode: 'fork' })
 */
export async function startFixtureServer(
  context: TestContext,
  settings: { host?: string; mode?: string } = {},
): Promise<StartedFixtureServer> {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-fixture-server-')),
  )
  const host = settings.host ?? '127.0.0.1'
  await copyFile(FIXTURE_SERVER, join(workspace, 'server.cjs'))
  await writeFile(
    join(workspace, 'fixture-server.json'),
    JSON.stringify({ mode: 'listen', ...settings, host, port: 0 }),
  )
  const child = spawn(process.execPath, ['server.cjs'], {
    cwd: workspace,
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  // A spawn failure fails the start instead of surfacing as an uncaught exception.
  const spawnFailure = new Promise<never>((_, reject) =>
    child.once('error', reject),
  )
  let output = ''
  let port: number | undefined
  child.stdout.setEncoding('utf8')
  // The output keeps flowing after the line, so the pipe never fills; only the text before it is kept.
  child.stdout.on('data', (chunk: string) => {
    if (port !== undefined) return
    output += chunk
    port = announcedPort(output, host)
  })
  const pid = child.pid
  context.after(async () => {
    try {
      if (pid !== undefined) {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          // The group is already gone.
        }
        await waitUntil(
          () => isProcessGroupGone(pid),
          'the fixture group to end',
          10_000,
        )
      }
    } finally {
      // The folder goes even when the group did not end in time.
      await removeTestFolder(workspace)
    }
    // Every port the fixture took is free again.
    if (port !== undefined && (await accepts(host, port)))
      throw new Error(`Port ${port} still accepts after the fixture ended.`)
  })
  const listeningPort = await Promise.race([
    spawnFailure,
    waitUntil(
      () => {
        // A fixture that ended before its line fails the start at once, instead of at the wait's deadline.
        if (
          port === undefined &&
          (child.exitCode !== null || child.signalCode !== null)
        )
          throw new Error(
            `The fixture server ended (${child.exitCode ?? child.signalCode}) before it listened.`,
          )
        return port
      },
      'the fixture to listen',
      15_000,
    ),
  ])
  if (pid === undefined) throw new Error('The fixture server did not start.')
  return { pid, processGroup: pid, port: listeningPort, workspace }
}
