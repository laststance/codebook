import assert from 'node:assert/strict'
import { test } from 'node:test'

import { WithheldTimes } from '../runtimeSupport/withheldTimes'

for (const { says, takenAtMs, isCovered } of [
  { says: 'long before', takenAtMs: 900, isCovered: false },
  { says: 'just before the news of it', takenAtMs: 980, isCovered: true },
  { says: 'during it', takenAtMs: 1_500, isCovered: true },
  {
    says: 'with a time shortly after its end, as the last ones of a stream have',
    takenAtMs: 2_014,
    isCovered: true,
  },
  { says: 'after its margin', takenAtMs: 2_051, isCovered: false },
])
  // Value: protects=no picture of a sign-in service is stored in the moment in which the page comes back: Chrome gives the last pictures of its stream a time ahead (13 of 250 ways in the review of Cycle 0204 part 3); fails_when=the time ends with the news of the new page
  test(`an image taken ${says} is ${isCovered ? 'withheld' : 'kept'}`, (context) => {
    // Arrange
    context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
    const times = new WithheldTimes({ beforeMs: 50, afterMs: 50 })
    times.begin()
    context.mock.timers.setTime(2_000)
    times.end()

    // Act
    const isWithheld = times.covers(takenAtMs, takenAtMs)

    // Assert
    assert.equal(isWithheld, isCovered)
  })
