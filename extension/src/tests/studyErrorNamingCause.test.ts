import assert from 'node:assert/strict'
import { test } from 'node:test'

import { EvidenceIntegrityError, StudyError } from '../errors'
import { studyErrorNamingCause } from '../utils/studyErrorNamingCause'

// Value: protects=the run failure that the maintenance turn sets for an evidence write failure naming that failure in its message, which becomes the run's terminal reason and its journaled run.failed reason, with its code and cause kept for the tool error; fails_when=the message stays "Evidence buffering or persistence failed.", or the code or the cause change; why_new=Cycle 0046 row 653; seam=none
test('a run failure with a generic sentence gets a message that names its cause, its code and cause kept', () => {
  // Arrange
  const failure = new StudyError(
    'EVIDENCE_UNAVAILABLE',
    'Evidence buffering or persistence failed.',
    'Error: ENOSPC: no space left on device, write',
  )

  // Act
  const named = studyErrorNamingCause(failure)

  // Assert
  assert.deepEqual(named.describe(), {
    code: 'EVIDENCE_UNAVAILABLE',
    message:
      'Evidence buffering or persistence failed. Cause: ENOSPC: no space left on device, write',
    cause: 'Error: ENOSPC: no space left on device, write',
    recovery:
      'Inspect the evidence failure and storage availability. Do not treat missing evidence as success. When codebook_continue names a required fact the debugger could not read, the run stays paused at that stop: read nodeTest.stops and the current participants.server.continueArguments of the run resource, then call codebook_continue with those arguments to go on without it (the earlier ones now answer STALE_PAUSE), or stop the run.',
    docs: 'codebook://help/errors/EVIDENCE_UNAVAILABLE',
  })
})

// Value: protects=a run failure that already says why the run failed staying the very error its path raised, so a subclass that readers tell by its class (EvidenceIntegrityError) keeps it; fails_when=such a failure is replaced by a new plain StudyError or its message gains a repeated cause; why_new=Cycle 0046 row 653; seam=none
test('a run failure whose message is its own cause stays the same error, its class kept', () => {
  // Arrange
  const deadline = new StudyError(
      'RUNTIME_FAILED',
      'Study wall deadline expired; history only.',
    ),
    integrity = new EvidenceIntegrityError(
      'Captured image no longer matches its sealed hash.',
    )

  // Act
  const namedDeadline = studyErrorNamingCause(deadline),
    namedIntegrity = studyErrorNamingCause(integrity)

  // Assert
  assert.equal(namedDeadline, deadline)
  assert.equal(namedIntegrity, integrity)
  assert.equal(
    namedDeadline.message,
    'Study wall deadline expired; history only.',
  )
  assert.equal(namedIntegrity instanceof EvidenceIntegrityError, true)
})

// Value: protects=a run failure that carries its own recovery (an extension run's PAUSE_HOLD_EXPIRED) keeping it when its message gains the cause; fails_when=the named failure answers the code's general recovery, which speaks of a paused server (N62 attempt 2, Cycle 0062); why_new=Cycle 0062 N62 attempt 2; seam=none
test('a run failure with its own recovery keeps that recovery when its message gains the cause', () => {
  // Arrange
  const failure = new StudyError(
    'PAUSE_HOLD_EXPIRED',
    'The study operation failed.',
    'A stop was held longer than 280 s.',
    'Tell the learner the extension stayed paused longer than 280 s.',
  )

  // Act
  const named = studyErrorNamingCause(failure)

  // Assert
  assert.equal(
    named.message,
    'The study operation failed. Cause: A stop was held longer than 280 s.',
  )
  assert.equal(
    named.describe().recovery,
    'Tell the learner the extension stayed paused longer than 280 s.',
  )
})
