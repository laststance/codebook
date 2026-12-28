import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test, type TestContext } from 'node:test'

import { DebuggedProcess, type DebuggedProcessEnd } from '../debuggedProcess'
import { isProcessGone } from '../utils/isProcessGone'

import { untilTrue } from './utils/untilTrue'

/** A program that starts another one, which holds its output open, and ends with 3 on SIGUSR2. */
const PROGRAM = `
const { spawn } = require('node:child_process')
const other = spawn('sleep', ['120'], { stdio: 'inherit' })
process.on('SIGUSR2', () => process.exit(3))
setInterval(() => {}, 1000)
console.log('ready ' + other.pid)
`

/** A program that starts another one as its answer to SIGTERM, which that one therefore never gets. */
const FORKING_PROGRAM = `
const { spawn } = require('node:child_process')
process.on('SIGTERM', () => {
  const late = spawn('sleep', ['120'], { stdio: 'ignore' })
  process.stdout.write('late ' + late.pid + '\\n', () => process.exit(0))
})
setInterval(() => {}, 1000)
console.log('ready')
`

/** Starts {@link PROGRAM} with one of its processes at a breakpoint. */
async function programAtBreakpoint(
  context: TestContext,
  endsWithLeader: boolean,
) {
  const child = spawn(process.execPath, ['-e', PROGRAM], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => (output += String(chunk)))
  const pid = child.pid!
  const state = { isPaused: true }
  let end: DebuggedProcessEnd | undefined
  const program = new DebuggedProcess(child, pid, {
    isPaused: () => state.isPaused,
    endsWithLeader,
    onEnd: (told) => (end = told),
  })
  context.after(async () => {
    context.mock.timers.reset()
    state.isPaused = false
    program.kill()
    await untilTrue(() => program.isGone(), 'the end of the group')
  })
  const [, otherId] = await untilTrue(
    () => /ready (\d+)/.exec(output),
    'the program',
  )
  return {
    program,
    state,
    otherProcess: Number(otherId),
    end: () => end,
    endItself: () => process.kill(pid, 'SIGUSR2'),
  }
}

// Value: protects=the port of a web server that ended is free, and no worker of it serves on: its workers go with it, whether one stands at a breakpoint or holds the output open; fails_when=the end waits for the one that is paused, or for the output, before it signals them; no_claim=one that ignores SIGTERM (bashScriptStop.test.ts).
test('what a server started ends at once with it, also while it is paused', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { otherProcess, end, endItself } = await programAtBreakpoint(
    context,
    true,
  )

  // Act: no timer runs, so nothing that waits can have come first.
  endItself()
  await untilTrue(() => isProcessGone(otherProcess), 'the other process')
  // The end may be waiting for its next look at what is left; a reset would take that turn of its timer away for good.
  const told = await untilTrue(() => {
    context.mock.timers.tick(10)
    return end()
  }, 'the end')

  // Assert
  assert.deepEqual(told, {
    exitCode: 3,
    wasAskedToEnd: false,
    wasKilled: false,
    hasEndedPrograms: true,
  })
})

// Value: protects=a stop of a web server that was starting a worker in that moment ends the worker too, a quarter of a second later; fails_when=the worker, which missed the signal, serves on until the group is killed after five seconds; no_claim=which signals a system loses in a fork
test('a server that starts a process while it is asked to end is asked a second time', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const child = spawn(process.execPath, ['-e', FORKING_PROGRAM], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => (output += String(chunk)))
  let end: DebuggedProcessEnd | undefined
  const program = new DebuggedProcess(child, child.pid!, {
    isPaused: () => false,
    endsWithLeader: true,
    onEnd: (told) => (end = told),
  })
  context.after(async () => {
    context.mock.timers.reset()
    program.kill()
    await untilTrue(() => program.isGone(), 'the end of the group')
  })
  await untilTrue(() => output.includes('ready'), 'the program')

  // Act
  program.askToEnd()
  const [, lateId] = await untilTrue(
    () => /late (\d+)/.exec(output),
    'the fork',
  )
  await untilTrue(() => program.hasExited(), 'the exit')
  const wasAlive = !isProcessGone(Number(lateId))
  context.mock.timers.tick(250)
  await untilTrue(() => isProcessGone(Number(lateId)), 'the late process')
  // The end looks for what is left at each turn of its timer.
  const told = await untilTrue(() => {
    context.mock.timers.tick(10)
    return end
  }, 'the end')

  // Assert
  assert.equal(wasAlive, true)
  assert.deepEqual(told, {
    exitCode: 0,
    wasAskedToEnd: true,
    wasKilled: false,
  })
})

// Value: protects=a fork of a test that stands at the learner's breakpoint can still be read when the test itself has ended; fails_when=it is ended with the test's own process; no_claim=how long it may stand.
test('a paused process of a test outlives the test’s own until it goes on', async (context) => {
  // Arrange
  const { program, state, otherProcess, end, endItself } =
    await programAtBreakpoint(context, false)

  // Act
  endItself()
  await untilTrue(() => program.hasExited(), 'the exit')
  // Longer than the last output is waited for, which the paused one holds open.
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  const wasAlive = !isProcessGone(otherProcess)
  const toldBefore = end()
  state.isPaused = false
  const told = await untilTrue(end, 'the end')

  // Assert
  assert.equal(wasAlive, true)
  assert.equal(toldBefore, undefined)
  assert.equal(told.exitCode, 3)
  assert.equal(isProcessGone(otherProcess), true)
})
