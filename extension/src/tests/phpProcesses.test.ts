import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DbgpFrame, DbgpInit } from '../dbgpConnection'
import { PhpProcesses } from '../phpProcesses'

const STARTED = 4711

const initOf = (processId: number, token?: string): DbgpInit => ({
  processId,
  token,
  phpVersion: '8.4.1',
  xdebugVersion: '3.5.3',
})

/** The processes of a run whose group holds the started process, 4712 and 4713; 9000 stands in another one, 9001 is gone, and of 9002 the system says nothing. */
const processesOfRun = (): PhpProcesses =>
  new PhpProcesses(
    'the-token',
    async (processId, group) =>
      ({ 4712: true, 4713: true, 9000: false, 9001: false })[processId] &&
      group === STARTED,
  )

const stackOf = (...names: string[]): DbgpFrame[] =>
  names.map((where, level) => ({ level, where, path: '/shop/a.php', line: 1 }))

// Value: protects=no other program of the machine becomes part of the run, whatever process it says it is; fails_when=a connection without the run's token, or of a process outside its group, is admitted; no_claim=that it gets no command (phpDebugServer.test.ts).
for (const [what, init, admission] of [
  ['without a token', initOf(STARTED), 'stranger'],
  ['with another token', initOf(STARTED, 'the-tokem'), 'stranger'],
  ['with the beginning of the token', initOf(STARTED, 'the'), 'stranger'],
  [
    'with the token, of a process of another group',
    initOf(9000, 'the-token'),
    'other-group',
  ],
  [
    'with the token, of a process that is gone',
    initOf(9001, 'the-token'),
    'other-group',
  ],
] as const)
  test(`a connection ${what} is not of this run`, async () => {
    assert.equal(await processesOfRun().admit(init, STARTED), admission)
  })

// Value: protects=an isolated test pauses also where the system does not say which group it stands in (a slow `ps`, or none): it has the run's token, which nobody else has; fails_when=no answer is taken for another group, and the test runs unseen; no_claim=which systems say nothing (isInProcessGroup.test.ts).
test('a process with the token is followed when the system does not tell its group', async () => {
  assert.equal(
    await processesOfRun().admit(initOf(9002, 'the-token'), STARTED),
    'admitted',
  )
})

// Value: protects=the started PHP and every PHP it starts are followed; fails_when=one of them is refused; no_claim=a process that leaves the group.
test('the started process and one of its group are of this run', async () => {
  // Arrange
  const processes = processesOfRun()

  // Act / Assert
  assert.equal(
    await processes.admit(initOf(4711, 'the-token'), STARTED),
    'admitted',
  )
  assert.equal(
    await processes.admit(initOf(4712, 'the-token'), STARTED),
    'admitted',
  )
})

// Value: protects=one process has one connection at a time: a second one could take the pauses of the first; fails_when=it is admitted, also when it comes while the first is still checked; no_claim=one that comes after the first (next test).
test('a second connection of one process is refused while the first is open', async () => {
  // Arrange
  const processes = processesOfRun()

  // Act
  const answers = await Promise.all([
    processes.admit(initOf(4712, 'the-token'), STARTED),
    processes.admit(initOf(4712, 'the-token'), STARTED),
  ])

  // Assert
  assert.deepEqual(answers, ['admitted', 'second'])
  assert.equal(
    await processes.admit(initOf(4712, 'the-token'), STARTED),
    'second',
  )
})

// Value: protects=PHP connects anew for each request of `php -S` and behind a preload script, and is followed each time, as the same thread; fails_when=what a process runs after its first connection is refused; no_claim=what Xdebug tells at an end (phpUnderXdebug.test.ts).
for (const [what, end] of [
  ['told its end', 'ended'],
  ['closed without a word', 'lost'],
] as const)
  test(`a process whose connection ${what} may connect again`, async () => {
    // Arrange
    const processes = processesOfRun()
    await processes.admit(initOf(4712, 'the-token'), STARTED)
    const threadId = processes.threadIdOf(4712)
    processes.threadIdOf(4713)

    // Act
    processes[end](4712)

    // Assert
    assert.equal(
      await processes.admit(initOf(4712, 'the-token'), STARTED),
      'admitted',
    )
    assert.equal(threadId, 1)
    assert.equal(processes.threadIdOf(4712), 1)
  })

// Value: protects=PHPUnit's own process is the runner also when a `php` that is a script asked PHP something first, or when a preload script ran before it; fails_when=the question keeps the place, so no stop pauses, or another program takes it from PHPUnit; no_claim=how a process says its end.
for (const [what, first, next, role] of [
  [
    'the question of a wrapper gives its place to the next PHP',
    4712,
    4713,
    'runner',
  ],
  [
    'the question of a wrapper gives its place to the started process',
    4712,
    STARTED,
    'runner',
  ],
  [
    'a preload script gives its place to the test of the same process',
    STARTED,
    STARTED,
    'runner',
  ],
  [
    'PHPUnit in the started process keeps its place at its end',
    STARTED,
    4712,
    'other',
  ],
] as const)
  test(what, () => {
    // Arrange
    const processes = processesOfRun()
    processes.roleOf(first, { atStart: [] })
    processes.ended(first)

    // Act
    processes.succeedRunner(next, STARTED)

    // Assert
    assert.equal(processes.roleOf(next, { atStart: [] }), role)
    assert.equal(processes.hasRunnerSaidEnd, role === 'other')
  })

// Value: protects=a program that PHPUnit starts does not take its place while PHPUnit runs; fails_when=it reads as the runner; no_claim=isolated tests (test below).
test('a runner that has not ended keeps its place', () => {
  // Arrange
  const processes = processesOfRun()
  processes.roleOf(4712, { atStart: [] })

  // Act
  processes.succeedRunner(4713, STARTED)

  // Assert
  assert.equal(processes.roleOf(4712, { atStart: [] }), 'runner')
  assert.equal(processes.roleOf(4713, { atStart: [] }), 'other')
})

// Value: protects=a stop counts in PHPUnit's own process and in its isolated test alone: a fork has the class and method of the test as well, and is told by how it connected; fails_when=a fork or another program reads as one of the two, or an isolated test does not; no_claim=which test runs there.
test('each process of a run is told for what it is', () => {
  // Arrange
  const processes = processesOfRun()
  const inTest = stackOf('Cart->total', 'CartTest->testTotal', '{main}')
  const isolated = stackOf(
    'Cart->total',
    'CartTest->testTotal',
    '__phpunit_run_isolated_test',
    '{main}',
  )

  // Act / Assert
  assert.equal(processes.roleOf(1, { atStart: [] }), 'runner')
  assert.equal(processes.roleOf(1, { atStart: [], now: inTest }), 'runner')
  assert.equal(processes.roleOf(2, { atStart: [] }), 'other')
  assert.equal(
    processes.roleOf(2, { atStart: [], now: isolated }),
    'isolated-test',
  )
  assert.equal(processes.roleOf(3, { atStart: [], now: inTest }), 'other')
  assert.equal(processes.roleOf(4, { atStart: inTest, now: inTest }), 'other')
  assert.equal(
    processes.roleOf(5, { atStart: isolated, now: isolated }),
    'other',
  )
})

// Value: protects=each request of a worker is followed without a look at the system for each, and its next connection counts although the last one is not seen closed yet; fails_when=a second connection of one process is refused, or `ps` is asked for each request; no_claim=what the connection serves (phpRequestDebugServer.test.ts).
test('a worker of a web server is of the run at each of its connections, and is looked up once', async () => {
  // Arrange
  const lookedUp: number[] = []
  const processes = new PhpProcesses('the-token', async (processId) => {
    lookedUp.push(processId)
    return processId !== 9000
  })
  const connections = [
    initOf(4712, 'the-token'),
    initOf(4712, 'the-token'),
    initOf(9000, 'the-token'),
    initOf(9000, 'the-token'),
    initOf(4713, 'the-tokem'),
  ]

  // Act
  const answers = []
  for (const init of connections)
    answers.push(await processes.isOfRun(init, STARTED))

  // Assert
  assert.deepEqual(answers, [true, true, false, false, false])
  assert.deepEqual(lookedUp, [4712, 9000])
})
