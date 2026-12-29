import assert from 'node:assert/strict'
import { type ChildProcess, fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { KeptProcessGroup } from '../keptProcessGroup'
import { isProcessGone } from '../utils/isProcessGone'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'
import { readProcessStart } from '../utils/readProcessStart'

import { createViteRepository } from './utils/createViteRepository'
import { endProcessesAfter } from './utils/endProcessesAfter'
import { freeLoopbackPort } from './utils/freeLoopbackPort'

const LAUNCHER = join(__dirname, '..', 'viteLauncher.js')

/** A process that leads its own group, with a worker in it that ignores the first signal, as a server with a busy worker does. */
async function startServer(context: TestContext, ignoresSigterm = false) {
  const child = spawn(
    process.execPath,
    [
      '-e',
      `${ignoresSigterm ? "process.on('SIGTERM', () => {});" : ''}
      const { spawn } = require('node:child_process')
      const worker = spawn(process.execPath, ['-e', 'process.send(process.pid); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      worker.once('message', (pid) => process.stdout.write(String(pid)))
      setInterval(() => {}, 1000)`,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], detached: true },
  )
  endProcessesAfter(context, () => [child.pid!], {
    group: true,
    held: () => [child.pid!],
  })
  const [chunk] = await once(child.stdout, 'data')
  return {
    pid: child.pid!,
    worker: Number(chunk),
    startedAt: (await readProcessStart(child.pid!)) ?? '',
  }
}

/** The launcher of a project's Vite, once it listens. */
async function listeningLauncher(context: TestContext): Promise<ChildProcess> {
  const repository = await createViteRepository(context)
  await repository.behave({ port: await freeLoopbackPort() })
  const launcher = fork(
    LAUNCHER,
    [
      JSON.stringify({
        viteEntry: join(repository.root, 'node_modules/vite/index.mjs'),
        root: repository.root,
      }),
    ],
    { cwd: repository.root, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  )
  context.after(() => launcher.kill('SIGKILL'))
  for (;;) {
    const [message] = (await once(launcher, 'message')) as [{ type: string }]
    if (message.type === 'vite-facts') launcher.send({ type: 'vite-listen' })
    if (message.type === 'vite-listening') return launcher
  }
}

/** Tells the launcher something and cuts its channel, as an editor that is killed does; settles once the launcher is gone. */
async function killEditorAfter(
  launcher: ChildProcess,
  ...messages: Array<Record<string, unknown>>
): Promise<void> {
  const gone = once(launcher, 'exit')
  for (const message of messages)
    await new Promise((resolve) => launcher.send(message, resolve))
  launcher.disconnect()
  await gone
}

const keep = ({ pid, startedAt }: { pid: number; startedAt: string }) => ({
  type: 'vite-keep-group',
  group: pid,
  startedAt,
})

// Value: protects=an editor that is killed leaves no web server that goes on working on the learner's database; fails_when=the launcher ends alone, or ends the server's first process and leaves its workers with the port; no_claim=the milliseconds between the end of the editor and this one
test('when the editor is killed, the launcher ends the page’s PHP with its workers, then itself', async (context) => {
  // Arrange
  const server = await startServer(context)
  const launcher = await listeningLauncher(context)

  // Act
  await killEditorAfter(launcher, keep(server))

  // Assert
  assert.equal(isProcessGroupGone(server.pid), true)
  assert.equal(isProcessGone(server.worker), true)
})

// Value: protects=a program of the learner that got the number of a server that is gone; fails_when=a group that was released, or a leader with another start, is signalled; no_claim=how soon a system gives a number again
test('a server that was ended, or whose number another program has, gets no signal', async (context) => {
  // Arrange
  const released = await startServer(context)
  const another = await startServer(context)
  const earlier = another.startedAt.replace(
    /^([^:]+:).*$/s,
    '$1an earlier time',
  )
  const first = await listeningLauncher(context)
  const second = await listeningLauncher(context)

  // Act
  await Promise.all([
    killEditorAfter(first, keep(released), { type: 'vite-release-group' }),
    killEditorAfter(second, keep({ ...another, startedAt: earlier })),
  ])

  // Assert
  assert.equal(isProcessGone(released.pid), false)
  assert.equal(isProcessGone(another.pid), false)
})

// Value: protects=a server that ignores the first signal ends too, and one whose number nobody can vouch for after the wait is not killed; fails_when=the second signal is left out, or goes out on the first answer; no_claim=none
test('a server that ignores the first signal is killed, unless its number went to another program meanwhile', async (context) => {
  // Arrange
  const endWith = async (later: (startedAt: string) => string) => {
    const server = await startServer(context, true)
    const signals: string[] = []
    const kept = new KeptProcessGroup(
      {
        signalGroup: (group, signal) => {
          signals.push(signal)
          process.kill(-group, signal)
        },
        readStart: async (processId) => {
          const now = await readProcessStart(processId)
          return now && signals.length > 0 ? later(now) : now
        },
      },
      100,
    )
    kept.hear(keep(server))
    // Act
    await kept.end()
    return signals
  }

  // Assert
  assert.deepEqual(await endWith((startedAt) => startedAt), [
    'SIGTERM',
    'SIGKILL',
  ])
  assert.deepEqual(await endWith((startedAt) => `${startedAt} later`), [
    'SIGTERM',
  ])
})
