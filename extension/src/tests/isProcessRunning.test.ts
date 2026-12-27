import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'

import { isProcessGone } from '../utils/isProcessGone'
import { isProcessRunning } from '../utils/isProcessRunning'

// Value: protects=an isolated test that was killed is over although PHPUnit has not read its end yet, so the run is not told as one that lost its debugger; fails_when=a process that ended and was not reaped reads as running, or a running one as ended; no_claim=a process id the system gave out again.
test('a process that ended is over also before its parent has read its end', async (context) => {
  // Arrange: the parent starts a program that ends, and one that does not, and then reads nothing any more.
  const parent = spawn(
    process.execPath,
    [
      '-e',
      `const { spawn } = require('node:child_process')
const ended = spawn('true')
const running = spawn('sleep', ['60'], { stdio: 'ignore' })
console.log([ended.pid, running.pid].join(' '))
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000)`,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], detached: true },
  )
  context.after(() => process.kill(-parent.pid!, 'SIGKILL'))
  const [line] = await once(parent.stdout.setEncoding('utf8'), 'data')
  const [ended = 0, running = 0] = String(line).split(' ').map(Number)

  // Act: `ps` is asked until it has seen the end, which comes a moment after the start.
  while (await isProcessRunning(ended)) await new Promise(setImmediate)

  // Assert
  assert.equal(isProcessGone(ended), false)
  assert.equal(await isProcessRunning(running), true)
  assert.equal(await isProcessRunning(2 ** 22 + 7), false)
})
