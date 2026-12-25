import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { BashDebugServer } from '../bashDebugServer'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  BASHES,
  folderWith,
  runUnderDebugger,
  type SeenPause,
} from './utils/bashUnderDebugger'

/** Two background jobs that reach the same line; the script waits for both. */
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
  'echo end',
  '',
].join('\n')

/** Asks the paused shell for all its variables, as the editor's Variables view does; `answered` settles with the answer. */
async function openQuestion(
  pause: SeenPause,
): Promise<{ answered: Promise<unknown> }> {
  const { scopes } = await pause.request<{ scopes: DebugProtocol.Scope[] }>(
    'scopes',
    { frameId: 1 },
  )
  const all = scopes.find(({ name }) => name === 'Globals and Callers')
  const answered = pause
    .request('variables', { variablesReference: all?.variablesReference })
    .catch(() => undefined)
  return { answered }
}

/** Waits until both jobs stand at the line; only the first one is told to the editor. */
const bothWait = (server: BashDebugServer): Promise<unknown> =>
  waitUntil(() => server['waitingShells'].length === 2, 'both jobs to wait')

/** Whether a request was answered, or with which sentence it was refused. */
const answerOf = (request: Promise<unknown>): Promise<string> =>
  request.then(
    () => 'ok',
    (error: Error) => error.message,
  )

for (const bash of BASHES) {
  // After the last stop the script worked on for a minute and a half while the editor still showed it as paused there (Devin Desktop, 2026-12-25).
  test(
    `${bash.label} tells the editor after each pause that the script runs on, before it prints anything more`,
    {
      skip: bash.skip,
    },
    async () => {
      // Arrange
      const script = await folderWith({
        'work.sh': [
          '#!/bin/bash',
          'echo one',
          'echo two',
          'sleep 0.2',
          'echo three',
          '',
        ].join('\n'),
      })

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder: script.folder,
        script: 'work.sh',
        breakpoints: { 'work.sh': [2, 3] },
      })
      await script.dispose()

      // Assert
      assert.deepEqual(debugged.told, [
        'stopped 1',
        'continued 1',
        'one\n',
        'stopped 1',
        'continued 1',
        'two\n',
        'three\n',
      ])
    },
  )

  // Such a request is refused, so the script stands where it stood; the editor must not show it as running.
  test(
    `${bash.label} stays paused for the editor when a request is refused, and runs on for it with a step`,
    {
      skip: bash.skip,
    },
    async () => {
      // Arrange
      const script = await folderWith({
        'nested.sh': [
          '#!/bin/bash',
          'make() {',
          '  echo "made $1"',
          '}',
          'value=$(make 7)',
          'value=$(echo "$(make 8)")',
          '',
        ].join('\n'),
      })
      const refusals: string[] = []

      // Act
      const debugged = await runUnderDebugger({
        bash: bash.path,
        folder: script.folder,
        script: 'nested.sh',
        breakpoints: { 'nested.sh': [3] },
        async onPause(pause) {
          for (const command of ['pause', 'evaluate'])
            await pause.request(command).catch(() => refusals.push(command))
          return 'stepOut'
        },
      })
      await script.dispose()

      // Assert
      assert.deepEqual(refusals, ['pause', 'evaluate', 'pause', 'evaluate'])
      // Each pause is in a subshell of its own depth, and the editor hears that this very thread runs on.
      assert.deepEqual(
        debugged.told.filter((told) => /^(?:stopped|continued) /.test(told)),
        ['stopped 2', 'continued 2', 'stopped 3', 'continued 3'],
      )
    },
  )

  // The second one took job b off the list without letting it go: nobody ever saw its pause, and the script waited for ever.
  test(
    `${bash.label}: a second Continue before the first one is answered leaves the next waiting job its own pause`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const script = await folderWith({ 'run.sh': TWO_JOBS })
      context.after(() => script.dispose())
      const answers: string[] = []

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: script.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [3] },
        async onPause(pause, count, server) {
          if (count === 2) return 'continue'
          context.after(() => server.signalTree('SIGKILL'))
          await bothWait(server)
          const { answered } = await openQuestion(pause)
          answers.push(
            ...(await Promise.all([
              answerOf(pause.request('continue')),
              answerOf(pause.request('continue')),
            ])),
          )
          await answered
          return 'threads'
        },
      })

      // Assert
      assert.deepEqual(answers, ['ok', 'The script is not paused.'])
      assert.equal(run.stops.length, 2)
      assert.deepEqual(run.stdout.split('\n').toSorted(), ['', 'a', 'b', 'end'])
      assert.equal(run.exitCode, 0)
    },
  )

  // The same for a job that dies while its Continue waits for the end of an answer: here the list of its locals.
  test(
    `${bash.label}: Continue for a job that is killed meanwhile leaves the next waiting job its own pause`,
    { skip: bash.skip },
    async (context) => {
      // Arrange
      const script = await folderWith({
        'run.sh': TWO_JOBS.replace(
          '  echo "$1"',
          '  local text; printf -v text "%9000000s" x\n  echo "$1"',
        ),
      })
      context.after(() => script.dispose())
      const jobs: string[] = []
      const answers: string[] = []

      // Act
      const run = await runUnderDebugger({
        bash: bash.path,
        folder: script.folder,
        script: 'run.sh',
        breakpoints: { 'run.sh': [4] },
        async onPause(pause, count, server) {
          const { shell } = server.paused!
          const job = shell.report.args[0]!.text
          jobs.push(job)
          if (count === 2) return 'continue'
          context.after(() => server.signalTree('SIGKILL'))
          await bothWait(server)
          await shell.names()
          // Nine megabytes do not fit between the two, so the job is still writing when it is killed.
          const socket = shell['socket']
          const hasBegun = new Promise<void>((resolve) =>
            socket.once('data', () => {
              socket.pause()
              resolve()
            }),
          )
          const listed = answerOf(pause.request('scopes', { frameId: 1 }))
          await hasBegun
          const continued = answerOf(pause.request('continue'))
          process.kill(
            Number(readFileSync(script.at(`${job}.pid`), 'utf8')),
            'SIGKILL',
          )
          socket.resume()
          answers.push(await listed, await continued)
          return 'threads'
        },
      })

      // Assert
      assert.deepEqual(answers, [
        'The paused shell went away.',
        'The script is not paused.',
      ])
      assert.deepEqual(jobs.toSorted(), ['a', 'b'])
      assert.equal(run.stdout, `${jobs[1]}\nend\n`)
      assert.equal(run.exitCode, 0)
    },
  )
}
