import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { ServerAnswerWait } from '../configuredBrowserRun/serverAnswerWait'

/**
 * Makes a wait whose clock the test drives.
 * @param context - The test, which owns the clock.
 * @returns The wait, `pass` to let time go by, and `moved`, by how much the run's limits stand later than at first.
 */
function waitWithClock(context: TestContext) {
  context.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  let movedMs = 0
  const wait = new ServerAnswerWait({
    moveDeadlines: (milliseconds) => {
      movedMs += milliseconds
    },
    printedBytes: () => 0,
  })
  return {
    wait,
    pass: (seconds: number): void => context.mock.timers.tick(seconds * 1_000),
    moved: (): number => movedMs,
  }
}

// Value: protects=the learner's time at the stops, which a slow compile must not shorten; fails_when=the run's limits do not move by exactly the time that the server took; no_claim=the timers of a run
test('the time in which the server worked, and no more, is added to the limits of the run', (context) => {
  // Arrange
  const { wait, pass, moved } = waitWithClock(context)

  // Act
  wait.begin()
  const movedDuringWait = moved()
  pass(280)
  wait.begin()
  pass(120)
  wait.end()

  // Assert
  assert.equal(movedDuringWait, 900_000)
  assert.equal(moved(), 400_000)
})

// Value: protects=the time a learner reads at a pause in the very request that is waited for, and the end of the run that they read there; fails_when=the pause counts as the server's work, so the limit passes while the server stands still, or the end stands later by time that the server has not used; no_claim=which pauses hold a request
test('the time at a pause is no work of the server', (context) => {
  // Arrange
  const { wait, pass, moved } = waitWithClock(context)
  wait.begin()
  pass(100)

  // Act
  wait.hold()
  pass(3_000)
  const leftAtPause = wait.leftMs()
  const movedAtPause = moved()
  wait.release()
  const movedAfterPause = moved()
  pass(50)
  const startedAtMs = wait.startedAtMs
  wait.end()

  // Assert
  assert.equal(leftAtPause, 800_000)
  assert.equal(movedAtPause, 100_000)
  assert.equal(movedAfterPause, 900_000)
  assert.equal(startedAtMs, 1_000_000 + 3_000_000)
  assert.equal(moved(), 150_000)
})

// Value: protects=an answer that comes while the learner reads at a stop of the page; fails_when=the time that the pause gave back is taken from the run a second time; no_claim=none
test('an answer at a pause takes nothing more from the limits of the run', (context) => {
  // Arrange
  const { wait, pass, moved } = waitWithClock(context)
  wait.begin()
  pass(100)

  // Act
  wait.hold()
  pass(60)
  wait.end()

  // Assert
  assert.equal(moved(), 100_000)
})

// Value: protects=a page that the server still works on when a limit of the entry load passes; fails_when=the wait ends although the answer is owed, or goes on without end once it came; no_claim=what the run does then
test('a late answer is waited for, and the page then has its usual time', (context) => {
  // Arrange
  const { wait, pass } = waitWithClock(context)

  // Act
  const beforeAnyRequest = wait.restMs(20_000)
  wait.begin()
  pass(60)
  const whileOwed = wait.restMs(20_000)
  wait.end()
  pass(5)
  const afterAnswer = wait.restMs(20_000)
  pass(15)
  const onceOver = wait.restMs(20_000)
  wait.begin()
  pass(900)
  const pastTheLimit = wait.restMs(20_000)

  // Assert
  assert.deepEqual(
    { beforeAnyRequest, whileOwed, afterAnswer, onceOver, pastTheLimit },
    {
      beforeAnyRequest: 0,
      whileOwed: 1_000,
      afterAnswer: 15_000,
      onceOver: 0,
      pastTheLimit: 0,
    },
  )
})

// Value: protects=the 20 s that the entry page has after the server's answer, on a computer so busy that the browser tells late where the page stands; fails_when=the time in which the page stood counts, or more than that time is given back
test('a time that is left out does not count since the answer', (context) => {
  // Arrange
  const { wait, pass } = waitWithClock(context)
  wait.begin()
  wait.end()
  pass(25)

  // Act
  const before = wait.restMs(20_000)
  wait.leaveOut(19_000)
  const after = wait.restMs(20_000)
  wait.leaveOut(60_000)
  const atMost = wait.restMs(20_000)

  // Assert
  assert.deepEqual(
    { before, after, atMost },
    { before: 0, after: 14_000, atMost: 20_000 },
  )
})

// Value: protects=the server's whole time, and the end of the run that the learner reads, when the news of the request comes after the news of the pause it led to; fails_when=a wait that begins at a pause runs while the learner reads, or moves the run's end there; no_claim=which news comes first
test('a wait that begins at a pause stands still until the pause is continued', (context) => {
  // Arrange
  const { wait, pass, moved } = waitWithClock(context)
  wait.hold()
  pass(40)

  // Act
  wait.begin()
  pass(60)
  const movedAtPause = moved()
  const leftAtPause = wait.leftMs()
  wait.release()
  const startedAtMs = wait.startedAtMs
  pass(10)
  wait.end()

  // Assert
  assert.equal(movedAtPause, 0)
  assert.equal(leftAtPause, 900_000)
  assert.equal(startedAtMs, 1_000_000 + 100_000)
  assert.equal(moved(), 10_000)
})

// Value: protects=the request after a pause that no wait was open for; fails_when=a pause that is over still holds the next wait, so the run's limits run out while the server works; no_claim=none
test('a pause that was continued before the request holds nothing back', (context) => {
  // Arrange
  const { wait, pass, moved } = waitWithClock(context)
  wait.hold()
  pass(40)
  wait.release()

  // Act
  wait.begin()
  pass(30)
  wait.end()

  // Assert
  assert.equal(moved(), 30_000)
})
