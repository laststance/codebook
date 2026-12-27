import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CART, CHOSEN, startPhpServer } from './utils/phpServerHarness'
import { untilTrue } from './utils/untilTrue'

const TAX = '/shop/src/Tax.php'

// Value: protects=each step button does its own step; fails_when=two are exchanged, or a step runs on to the next breakpoint; no_claim=where PHP ends a step (phpUnderXdebug.test.ts).
for (const [button, command, asked] of [
  ['Step Over', 'next', 'step_over'],
  ['Step Into', 'stepIn', 'step_into'],
  ['Step Out', 'stepOut', 'step_out'],
] as const)
  test(`${button} pauses where the step ends`, async (context) => {
    // Arrange
    const { dap, server, connectRunner, stopped } =
      await startPhpServer(context)
    const php = await connectRunner()
    php.breakAt(CART, 12)
    await stopped(1)

    // Act
    await dap.request(command, { threadId: 1 })
    await untilTrue(() => php.runsBy, 'the step')
    const { runsBy } = php
    php.breakAt(TAX, 4)
    const body = await stopped(2)

    // Assert
    assert.equal(runsBy, asked)
    assert.deepEqual(body, {
      reason: 'step',
      threadId: 1,
      allThreadsStopped: false,
    })
    assert.equal(server.paused?.frames[0]?.path, TAX)
    assert.deepEqual(server.paused?.runningTest, CHOSEN)
  })

// Value: protects=a stop a step comes to is captured as every stop; fails_when=the pause does not name its breakpoint; no_claim=whose pause the gate makes of it.
test('a step that ends on a stop names it', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped } = await startPhpServer(context, {
    stops: [
      { index: 0, realPath: CART, line: 12 },
      { index: 1, realPath: CART, line: 13 },
    ],
  })
  const php = await connectRunner()
  php.breakAt(CART, 12)
  await stopped(1)

  // Act
  await dap.request('next', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'the step')
  php.breakAt(CART, 13)
  const { reason, hitBreakpointIds } = await stopped(2)

  // Assert
  assert.equal(reason, 'breakpoint')
  assert.deepEqual(hitBreakpointIds, [2])
})

// Value: protects=a learner who steps out of the chosen test still pauses where the step ends, and no stop is captured there; fails_when=the step runs on, or the pause names the declared stop or a test; no_claim=nothing more.
test('a step that ends outside the test pauses as a step', async (context) => {
  // Arrange
  const { dap, server, told, connectRunner, stopped } =
    await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12)
  await stopped(1)

  // Act
  await dap.request('stepOut', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'the step')
  php.test = undefined
  php.breakAt(CART, 12)
  const body = await stopped(2)

  // Assert
  assert.deepEqual(body, {
    reason: 'step',
    threadId: 1,
    allThreadsStopped: false,
  })
  assert.equal(server.paused?.runningTest, undefined)
  assert.deepEqual(told.passed, [])
})

// Value: protects=a learner who steps in a fork, which has the chosen test on its stack too, captures no declared stop there; fails_when=the pause names the stop; no_claim=nothing more.
test('a step onto a stop in a fork does not name the stop', async (context) => {
  // Arrange
  const { dap, connect, connectRunner, otherProcesses, stopped, told } =
    await startPhpServer(context, {
      breakpoints: [
        [CART, 12],
        [CART, 20],
      ],
    })
  await connectRunner()
  const fork = await connect({
    processId: otherProcesses[0]!,
    stack: [{ where: 'pcntl_fork', path: CART, line: 9 }],
  })
  fork.test = CHOSEN
  await untilTrue(() => fork.runsBy, 'the fork goes on')
  fork.breakAt(CART, 20)
  await stopped(1)

  // Act
  await dap.request('next', { threadId: 2 })
  await untilTrue(() => fork.runsBy, 'the step')
  fork.breakAt(CART, 12)
  const body = await stopped(2)

  // Assert
  assert.deepEqual(body, {
    reason: 'step',
    threadId: 2,
    allThreadsStopped: false,
  })
  assert.deepEqual(told.passed, [])
})

// Value: protects=a step is over at its first pause: Continue then runs to the next breakpoint; fails_when=a place without a breakpoint pauses after Continue; no_claim=a program that calls xdebug_break (it goes on, as here).
test('after Continue PHP does not pause without a breakpoint', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped } = await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12)
  await stopped(1)
  await dap.request('next', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'the step')
  php.breakAt(TAX, 4)
  await stopped(2)
  await dap.request('continue', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'PHP goes on')
  const runsBefore = php.commands.filter(({ name }) => name === 'run').length

  // Act
  php.breakAt(TAX, 5)
  await untilTrue(
    () => php.commands.filter(({ name }) => name === 'run').length > runsBefore,
    'PHP goes on again',
  )

  // Assert
  assert.equal(dap.bodiesOf('stopped').length, 2)
})

// Value: protects=a step off the last statement ends the test with its own code; fails_when=PHP is left waiting there; no_claim=nothing more.
test('a step off the last statement ends the run', async (context) => {
  // Arrange
  const { dap, connectRunner, stopped, ended, endProgram } =
    await startPhpServer(context)
  const php = await connectRunner()
  php.breakAt(CART, 12)
  await stopped(1)

  // Act
  await dap.request('next', { threadId: 1 })
  await untilTrue(() => php.runsBy, 'the step')
  php.stopping()
  await untilTrue(() => php.runsBy, 'PHP may end')
  php.die()
  endProgram()

  // Assert
  assert.deepEqual(await ended(), { kind: 'ended', exitCode: 0 })
})
