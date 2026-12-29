import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { Server } from 'node:net'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { BashDebugServer, type BashRunEnd } from '../bashDebugServer'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGone } from '../utils/isProcessGone'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'

import { BASHES, folderWith, runUnderDebugger } from './utils/bashUnderDebugger'
import { dapFrame } from './utils/fakeLldbDap'

// The script ran after the editor had heard that the run was over.
test('a script does not start when the end is asked for while the debugger opens its port', async (context) => {
  // Arrange
  const repository = await folderWith({
    'run.sh': '#!/bin/bash\necho ran > ran\n',
  })
  context.after(() => repository.dispose())
  const listeners: Server[] = []
  const listen = Server.prototype.listen
  context.mock.method(
    Server.prototype,
    'listen',
    function (this: Server, ...args: Parameters<Server['listen']>) {
      listeners.push(this)
      return listen.apply(this, args)
    },
  )
  const ends: BashRunEnd[] = []
  const exits: unknown[] = []
  const server = new BashDebugServer({
    bash: '/bin/bash',
    bashOptions: [],
    script: repository.at('run.sh'),
    scriptName: './run.sh',
    shownName: 'run.sh',
    citedFiles: [],
    sanitizeValue: (text) => text,
    onContact: () => undefined,
    onNoContact: () => assert.fail('no contact was reported'),
    onEnd: (end) => ends.push(end),
  })
  server.onExit((code) => exits.push(code))
  // A script that started all the same must not outlive the test.
  context.after(() => {
    server.signalTree('SIGKILL')
    for (const listener of listeners) listener.close()
  })
  const send = (command: string, args?: unknown): void =>
    server.writeStdin(
      dapFrame({ seq: 1, type: 'request', command, arguments: args }),
    )

  // Act
  send('initialize')
  send('launch', { args: [], cwd: repository.folder, env: { PATH: '/bin' } })
  send('configurationDone')
  send('terminate')
  await waitUntil(() => exits.length > 0, 'the end of the session')
  await delay(500)

  // Assert
  assert.deepEqual(ends, [
    { wasAskedToEnd: true, wasKilled: false, declined: [] },
  ])
  assert.deepEqual(exits, [null])
  assert.equal(server.pid, undefined)
  assert.equal(server.isTreeGone(), true)
  assert.equal(existsSync(repository.at('ran')), false)
  assert.deepEqual(
    listeners.map(({ listening }) => listening),
    [false],
  )
})

for (const bash of BASHES) {
  // The run read as ended while a program of the script went on writing files.
  test(
    `${bash.label}: a program left in the background that ignores SIGTERM is gone before the run's end is told`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          `(trap '' TERM; for n in {1..300}; do sleep 0.1; done) >/dev/null 2>&1 &`,
          'echo $! > background.pid',
          'echo "started"',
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
      })
      const pid = Number(readFileSync(repository.at('background.pid'), 'utf8'))

      // Assert
      assert.equal(isProcessGone(pid), true)
      assert.equal(isProcessGroupGone(run.server.pid ?? 0), true)
      assert.equal(run.stdout, 'started\n')
      assert.deepEqual(run.end, {
        exitCode: 0,
        wasAskedToEnd: false,
        // The script itself ended; only the program it left was killed.
        wasKilled: false,
        hasEndedPrograms: true,
        declined: [],
      })
    },
  )

  // The learner's Stop came back as a natural exit with code 143, and the replay as complete.
  test(
    `${bash.label}: an end the editor asked for is told as asked for`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': '#!/bin/bash\necho one\necho two\n',
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [2] },
        onPause: async () => 'terminate',
      })

      // Assert
      assert.equal(run.stdout, '')
      assert.equal(run.end?.exitCode, 143)
      assert.equal(run.end?.wasAskedToEnd, true)
      assert.equal(run.end?.wasKilled, false)
    },
  )

  // Nobody followed the editor's Stop with SIGKILL, so a script whose cleanup never comes to an end lived on.
  test(
    `${bash.label}: a script that does not end is killed within the bound of the editor's Stop`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          "trap 'while :; do sleep 0.1; done' EXIT",
          'echo ready > ready',
          'for n in {1..300}; do sleep 0.1; done',
          '',
        ].join('\n'),
      })
      context.after(() => repository.dispose())
      const startedAt = performance.now()

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause) {
          await pause.request('continue', { threadId: 1 })
          // Right behind Continue the end can come without the trap (Issue 555); this test is about a script that runs on.
          await waitUntil(
            () => existsSync(repository.at('ready')),
            'the script to run on',
          )
          return 'terminate'
        },
      })

      // Assert
      assert.equal(run.end?.wasKilled, true)
      assert.equal(run.end?.leftGroup, undefined)
      assert.equal(run.exitCode, 137)
      assert.ok(performance.now() - startedAt < 10_000)
    },
  )

  // The trap ran with its error output thrown away, inside the debugger's own redirection.
  test(
    `${bash.label}: what the EXIT trap writes after a Stop at a pause reaches both outputs`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          "trap 'echo out; echo err >&2' EXIT",
          'echo never',
          '',
        ].join('\n'),
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        onPause: async () => 'terminate',
      })

      // Assert
      assert.equal(run.stdout, 'out\n')
      assert.equal(run.stderr, 'err\n')
      assert.equal(run.exitCode, 143)
    },
  )

  // The learner looked at a job that was killed under them one second after the script had ended.
  test(
    `${bash.label}: a background job that waits at a breakpoint stays there after the script itself ended`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          'job() {',
          '  echo "job goes on"',
          '}',
          'job &',
          'exit 5',
          '',
        ].join('\n'),
      })
      context.after(() => repository.dispose())

      let command: unknown

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause) {
          await delay(1_800)
          command = (await pause.scope('Shell')).BASH_COMMAND
        },
      })

      // Assert
      assert.deepEqual(run.stops, ['job run.sh:3 in a subshell'])
      assert.equal(command, String.raw`"echo \"job goes on\""`)
      assert.equal(run.exitCode, 5)
      assert.equal(run.stderr, '')
    },
  )

  // The step ran on to the end, and nothing said that Codebook had ended the job in the middle of it.
  test(
    `${bash.label}: a step in a background job that ends with the script says so in the Debug Console`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': [
          '#!/bin/bash',
          'job() {',
          '  sleep 20',
          '  echo two >>job.log',
          '}',
          'job &',
          'echo main',
          '',
        ].join('\n'),
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        onPause: async () => 'next',
      })

      // Assert
      assert.deepEqual(run.stops, ['job run.sh:3 in a subshell'])
      assert.equal(run.exitCode, 0)
      assert.equal(existsSync(repository.at('job.log')), false)
      assert.equal(
        run.console,
        'The script ended while programs it had started in the background still ran, and Codebook ended them. A step in one of them ends there.\n',
      )
    },
  )

  // The job wrote into its own output that Codebook had stopped the script, and sent a signal to a process group that was gone.
  test(
    `${bash.label}: a job in a process group of its own goes on in silence after the run, also past a breakpoint`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const files = {
        'run.sh': [
          '#!/bin/bash',
          'late() {',
          '  until [ -e go ]; do sleep 0.05; done',
          '  echo late',
          '  echo done; touch over',
          '}',
          'set -m',
          'late >late.log 2>&1 </dev/null &',
          'echo main',
          '',
        ].join('\n'),
      }
      const repository = await folderWith(files)
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [4, 5] },
      })
      writeFileSync(repository.at('go'), '')
      await waitUntil(
        () => existsSync(repository.at('over')),
        'the end of the job',
      )

      // Assert
      assert.equal(run.stdout, 'main\n')
      assert.equal(run.exitCode, 0)
      assert.equal(
        readFileSync(repository.at('late.log'), 'utf8'),
        'late\ndone\n',
      )
    },
  )

  // The run waited for the dead shell's pause to be continued, and never ended.
  test(
    `${bash.label}: a script that is killed from outside at a pause ends the run`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        'run.sh': '#!/bin/bash\necho one\n',
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [2] },
        async onPause(_pause, _count, server) {
          process.kill(server.pid ?? 0, 'SIGKILL')
          await waitUntil(() => server.isTreeGone(), 'the end of the run')
          return 'threads'
        },
      })

      // Assert
      assert.equal(run.exitCode, 137)
      assert.equal(run.stdout, '')
      assert.equal(run.end?.wasAskedToEnd, false)
    },
  )

  // `cwd: "bin"` made `bin/-hello.sh` into the option letters `-hello.sh`.
  test(
    `${bash.label}: a script whose name begins with a hyphen is run, not read as options`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const repository = await folderWith({
        '-hello.sh': '#!/bin/bash\necho "hello $0 $1"\n',
      })
      context.after(() => repository.dispose())

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: repository.folder,
        script: '-hello.sh',
        args: ['-x'],
        breakpoints: { '-hello.sh': [2] },
        target: { bashOptions: ['-eu', '-o', 'pipefail'] },
      })

      // Assert
      assert.deepEqual(run.stops, ['main -hello.sh:2'])
      assert.equal(run.stdout, 'hello -hello.sh -x\n')
    },
  )
}

// A program that outlives SIGKILL (another user's, or stuck in the kernel) must not be reported as ended.
test('a process group that does not go away is told as left, with its number, within the bound', async (context) => {
  // Arrange
  const repository = await folderWith({
    'run.sh': '#!/bin/bash\necho one\n',
  })
  context.after(() => repository.dispose())
  const kill = process.kill
  const sent: Array<string | number | undefined> = []
  context.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number) => {
      if (pid > 0) return kill.call(process, pid, signal)
      if (signal !== 0) sent.push(signal)
      return true
    },
  )
  const startedAt = performance.now()

  // Act
  const run = await runUnderDebugger({
    bash: '/bin/bash',
    folder: repository.folder,
    script: 'run.sh',
    breakpoints: { 'run.sh': [2] },
  })

  // Assert
  assert.ok(run.server.pid)
  assert.equal(run.end?.leftGroup, run.server.pid)
  assert.equal(
    run.console,
    `The script ended, but a program the script started is still running in process group ${run.server.pid}, although Codebook sent it SIGTERM and SIGKILL: list it with "pgrep -l -g ${run.server.pid}" in a terminal, and end it there or restart the computer.\n`,
  )
  assert.equal(run.server.isTreeGone(), false)
  assert.deepEqual(sent, ['SIGTERM', 'SIGKILL'])
  assert.ok(performance.now() - startedAt < 8_000)
})
