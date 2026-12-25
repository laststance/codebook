import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { connect } from 'node:net'
import { test, type TestContext } from 'node:test'

import type { BashDebugServer } from '../bashDebugServer'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  BASHES,
  type BashResult,
  folderWith,
  runUnderDebugger,
  writtenPid,
} from './utils/bashUnderDebugger'

/** Two background jobs that pause on the same line, each with its process id in a file, and a script that waits for both. */
const TWO_JOBS = [
  '#!/bin/bash',
  'work() {',
  '  echo "$1"',
  '}',
  'work a &',
  'echo $! >a.pid',
  'work b &',
  'echo $! >b.pid',
  'wait',
  '',
].join('\n')

/** Notes each SIGTERM to a process group in `events`; it is sent all the same. */
function noteSignals(context: TestContext, events: string[]): void {
  const kill = process.kill.bind(process)
  context.mock.method(
    process,
    'kill',
    (pid: number, signal?: NodeJS.Signals): true => {
      if (pid < 0 && signal === 'SIGTERM') events.push('signal')
      return kill(pid, signal)
    },
  )
}

/** Opens a connection to the debugger's port that says nothing, and closes it, as another shell or program can do at any time. */
async function connectAndLeave(server: BashDebugServer): Promise<void> {
  const address = server['listener']?.address()
  assert.ok(address && typeof address === 'object')
  const stranger = connect(address.port, '127.0.0.1')
  stranger.on('connect', () => stranger.end())
  stranger.resume()
  await once(stranger, 'close')
}

for (const bash of BASHES) {
  // The signal came while Bash still answered: the EXIT trap printed to Codebook instead of the script's output. A shell that is stopped holds its answer back for certain.
  test(
    `${bash.label}: Stop sends no signal before the paused shell has left its pause, whoever else connects meanwhile`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': "#!/bin/bash\ntrap 'echo cleaned' EXIT\necho work\n",
      })
      context.after(() => repository.dispose())
      const events: string[] = []
      noteSignals(context, events)

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause, _count, server) {
          const pid = server.pid!
          server.paused!.shell['socket'].once('close', () =>
            events.push('left'),
          )
          process.kill(pid, 'SIGSTOP')
          await pause.request('terminate')
          await connectAndLeave(server)
          events.push('still held')
          process.kill(pid, 'SIGCONT')
          return 'threads'
        },
      })

      // Assert
      assert.deepEqual(events, ['still held', 'left', 'signal'])
      assert.equal(run.stdout, 'cleaned\n')
      assert.equal(run.exitCode, 143)
    },
  )

  // The time to answer was one for all shells in a row, and a dead one used it up: the next one got its signal in the middle of its answer.
  test(
    `${bash.label}: a paused shell that dies during a Stop does not hurry the signal for another one`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({ 'run.sh': TWO_JOBS })
      context.after(() => repository.dispose())
      const events: string[] = []
      noteSignals(context, events)

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause, _count, server) {
          await waitUntil(
            () => server['waitingShells'].length === 2,
            'both jobs to wait',
          )
          const [first, second] = await Promise.all(
            server['waitingShells'].map(async ({ shell }) => ({
              socket: shell['socket'],
              pid: await writtenPid(
                repository.at(`${shell.report.args[0]?.text}.pid`),
              ),
            })),
          )
          assert.ok(first && second)
          second.socket.once('close', () => events.push('second left'))
          process.kill(first.pid, 'SIGSTOP')
          process.kill(second.pid, 'SIGSTOP')
          await pause.request('terminate')
          // A reset of the connection comes before its close and is no failure here.
          const isClosed = new Promise((resolve) =>
            first.socket.once('close', resolve),
          )
          process.kill(first.pid, 'SIGKILL')
          await isClosed
          events.push('first died')
          process.kill(second.pid, 'SIGCONT')
          return 'threads'
        },
      })

      // Assert
      assert.deepEqual(events, ['first died', 'second left', 'signal'])
      assert.equal(run.stdout, '')
      assert.equal(run.exitCode, 143)
    },
  )

  // Continue let the shell run its next command, which the learner had just stopped.
  test(
    `${bash.label}: Continue is refused from the moment of a Stop, also one that was still waiting, and no further command runs`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': '#!/bin/bash\nnames=(a b)\necho work\ntouch ran\n',
      })
      context.after(() => repository.dispose())
      const answers: unknown[] = []

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause, _count, server) {
          const pid = server.pid!
          process.kill(pid, 'SIGSTOP')
          // The question stays open, so this Continue has to wait for its answer.
          const reading = pause.scope('Script variables').catch(() => undefined)
          await waitUntil(
            () => server.paused!.shell['knownNames'] !== undefined,
            'the question',
          )
          const goingOn = [pause.request('continue')]
          const stopping = pause.request('terminate')
          goingOn.push(pause.request('continue'))
          process.kill(pid, 'SIGCONT')
          answers.push(
            ...(await Promise.allSettled(goingOn)).map((answer) =>
              answer.status === 'rejected' ? answer.reason.message : 'ok',
            ),
          )
          await Promise.all([reading, stopping])
          return 'threads'
        },
      })

      // Assert
      assert.deepEqual(answers, [
        'The script is not paused.',
        'The script is not paused.',
      ])
      assert.equal(existsSync(repository.at('ran')), false)
      assert.equal(run.stdout, '')
      assert.equal(run.exitCode, 143)
    },
  )

  // On Linux the line that lets the shell go overtook the signal in every second Stop: Bash finished its `read`, and a TERM trap found the `$?` of that.
  test(
    `${bash.label}: a paused shell goes on only some time after the signal, and its TERM trap finds the script's $?`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          'three() { return 3; }',
          `trap 'echo "handled $?"' TERM`,
          'three',
          'echo "work $?"',
          '',
        ].join('\n'),
      })
      context.after(() => repository.dispose())
      const kill = process.kill.bind(process)
      context.mock.method(
        process,
        'kill',
        (pid: number, signal?: NodeJS.Signals): true => {
          // Late enough that Bash stands in its `read` for certain.
          if (signal === 'SIGTERM') setTimeout(() => kill(pid, signal), 100)
          return signal === 'SIGTERM' || kill(pid, signal)
        },
      )

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [5] },
        onPause: async () => 'terminate',
      })

      // Assert
      assert.equal(run.stdout, 'handled 3\nwork 3\n')
      assert.equal(run.exitCode, 0)
    },
  )

  // The shell took the end of its connection for a lost debugger, and signalled the script a second time: its cleanup ran twice.
  test(
    `${bash.label}: a script that got its signal runs its TERM trap once when the editor goes away before the shell is let go`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh':
          "#!/bin/bash\ntrap 'echo handled; : >handled' TERM\necho work\n",
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause, _count, server) {
          await pause.request('terminate')
          await waitUntil(
            () => existsSync(repository.at('handled')),
            'the TERM trap',
          )
          for (const socket of server['openSockets']) socket.destroy()
          return 'threads'
        },
      })

      // Assert
      assert.equal(run.stdout, 'handled\nwork\n')
      assert.equal(run.stderr, '')
      assert.equal(run.exitCode, 0)
    },
  )

  // The debugger held the error output open with /dev/null, so the handler took the branch it does not take alone; and its `read` got the debugger's next line.
  test(
    `${bash.label}: a handler that runs at a pause finds the script's own input, and the error output closed when the script has closed it`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          'exec 2>&-',
          'trap \'if : >&2; then echo open; else echo closed; fi; read -r line; echo "read [$line]"\' USR1',
          'echo work',
          '',
        ].join('\n'),
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [4] },
        async onPause(_pause, _count, server) {
          process.kill(server.pid!, 'SIGUSR1')
        },
      })

      // Assert
      assert.equal(run.stdout, 'closed\nread []\nwork\n')
      assert.equal(run.exitCode, 0)
    },
  )

  // Bash ran the handler before it had put the output of its last answer back, so `cleaned` went to Codebook; and beside other shells a Mac says now and then
  // that an open error output is not there, so `late` went nowhere. Each came in a few of a hundred runs, so there are many here.
  for (const signal of ['EXIT', 'TERM'])
    test(
      `${bash.label}: what a trap on ${signal} prints arrives in its own stream when Stop comes right behind the reading of values`,
      { skip: bash.skip },
      async (context) => {
        // Arrange
        const script = [
          '#!/bin/bash',
          'part() {',
          '  local one=1 two=2',
          '  while [[ ! -e go ]]; do :; done',
          '}',
          `trap 'echo "cleaned $1"; echo late >&2; exit 7' ${signal}`,
          'part x',
          '',
        ].join('\n')
        for (let other = 0; other < 3; other += 1) {
          const shell = spawn(bash.path, [
            '-c',
            'while :; do [[ -e /dev/fd/2 ]]; done',
          ])
          context.after(() => shell.kill('SIGKILL'))
        }
        const stopOnce = async (): Promise<
          Pick<BashResult, 'stdout' | 'stderr'>
        > => {
          const repository = await folderWith({ 'run.sh': script })
          context.after(() => repository.dispose())
          const { stdout, stderr } = await runUnderDebugger({
            bash: bash.path,
            folder: repository.folder,
            script: 'run.sh',
            breakpoints: { 'run.sh': [4] },
            async onPause(pause) {
              await pause.scope('Locals')
              return 'terminate'
            },
          })
          return { stdout, stderr }
        }

        // Act
        const printed: Array<Pick<BashResult, 'stdout' | 'stderr'>> = []
        for (let round = 0; round < 12; round += 1)
          printed.push(...(await Promise.all([1, 2, 3, 4].map(stopOnce))))

        // Assert
        assert.deepEqual(
          printed,
          Array.from({ length: 48 }, () => ({
            stdout: 'cleaned x\n',
            stderr: 'late\n',
          })),
        )
      },
    )
}
