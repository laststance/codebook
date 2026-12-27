import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import type { recordedReaderHarness } from '../studyWorkspaceHarness'

/**
 * Saves a second recording in the harness's workspace, as a second run that the learner stops, so a test can have an agent open another study.
 * @param harness - The recorded-reader harness whose service records the second run.
 * @returns The second recording's study id, which differs from the harness's own.
 * @example const otherStudyId = await recordSecondStudy(harness)
 */
export async function recordSecondStudy(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): Promise<string> {
  harness.service.start({
    instanceId: harness.service.instanceId,
    profile: 'repository-browser',
    configuration: harness.configuration,
    key: randomUUID(),
  })
  const otherRecord = [...harness.service.records.values()].at(-1)!
  await otherRecord.preparation
  assert.ok(otherRecord.recording)
  otherRecord.recording.frame({
    bytes: harness.png,
    elapsedMs: 20,
    kind: 'stream',
  })
  harness.clock(1_100)
  await harness.reader.action('click')
  harness.clock(1_200)
  await harness.reader.action('stop')
  return otherRecord.recording.header.studyId
}
