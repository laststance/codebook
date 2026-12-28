import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import type { RecordingIndex } from '../recordingSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { citationContext } from '../utils/citationContext'
import type { PageRequestsFact } from '../utils/pageRequestsFact'
import { pageRequestsNoteOf } from '../utils/projectPauseNames'
import { projectRecording } from '../utils/projectRecording'
import { validateRecordingContext } from '../utils/validateRecordingContext'

import { workspaceHarness } from './studyWorkspaceHarness'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'

/** The fact of the browser pause in operation 2's handler (recorded at 2,000 ms), before the page sent anything. */
const NOTHING_OBSERVED: PageRequestsFact = {
  available: true,
  sinceOperation: 2,
  requests: [],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "No request of the page to the application was observed between operation 2's input and this pause.",
}

/** The fact of the server pause after operation 4 (recorded at 4,000 ms): the page's POST, still waiting while the server serves it. */
const POST_OBSERVED: PageRequestsFact = {
  available: true,
  sinceOperation: 4,
  requests: [
    {
      method: 'POST',
      path: '/reception/bookings',
      type: 'fetch',
      sentAfterMs: 40,
      state: 'unanswered',
    },
  ],
  omitted: 0,
  settled: true,
  basis: 'observed',
  sentence:
    "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, no answer yet).",
}

/**
 * Gives the shared operations study (browser stop at 2,000 ms, server stop at 4,000 ms, browser stop at 6,000 ms; base format 8) the facts of its first two pauses as format 26; its last pause carries none.
 * @param workspaceKey - The library's workspace key, which the saved study must name.
 * @returns A decodable format 26 study.
 * @example factsOnFirstTwoPauses(key).observations[2]?.pageRequests // => undefined
 */
function factsOnFirstTwoPauses(workspaceKey: string): ConfiguredStudy {
  const study = createOperationsStudy()
  const facts = [NOTHING_OBSERVED, POST_OBSERVED]
  return {
    ...study,
    workspaceKey,
    version: 26,
    observations: study.observations.map((observation, position) =>
      // The last pause stands for one that carried no fact.
      facts[position]
        ? { ...observation, pageRequests: facts[position] }
        : observation,
    ),
  }
}

/**
 * Builds the verified recording journal of a study: one frame at 200 ms, recorded from 0 to 7,000 ms.
 * @param study - The study the recording belongs to.
 * @returns The finalized journal.
 * @example projectRecording(recordingIndexOf(study), context, 2_000)
 */
function recordingIndexOf(study: ConfiguredStudy): RecordingIndex {
  return {
    header: {
      version: 3,
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
      createdAt: study.createdAt,
      startedMs: 0,
      clock: 'runtime-receipt-ms',
      sampleIntervalMs: 50,
      owner: { pid: 1, hostname: 'test', sessionId: study.instanceId },
    },
    entries: [
      {
        type: 'frame',
        sequence: 1,
        elapsedMs: 200,
        hash: sha256('frame 200'),
        byteLength: 10,
        width: 10,
        height: 10,
        kind: 'stream',
      },
    ],
    status: 'finalized',
    endMs: 7000,
    lastVerifiedMs: 7000,
  }
}

// Value: protects=AC 8 and AC 9 the Study view message of a format 26 replay reopened from the library gives the pane, with each Observed moment, the sentence its pause saved, and the not-recorded sentence for the moment whose pause carried none; fails_when=StudyWorkspace leaves pageRequestsSentence off the moments, gives a moment another moment's sentence, or leaves the moment without a fact silent; no_claim=the pane's drawing of the line (Reader DOM check) and a real editor window (Task 5); stand-ins: the workspace harness's fake editor and the shared operations study fixture for a saved run
test('the Study view message of a reopened format 26 replay names each moment’s page request sentence and says where none was recorded', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = factsOnFirstTwoPauses(library.workspaceKey)
    await library.saveStudy(study)
    await harness.reader.open()
    // Act
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: study.id,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === study.id &&
        !harness.reader.inspect().view!.loading,
      'the reopened format 26 study is selected',
      READER_RESULT_BOUND_MS,
    )
    const moments = harness.reader.inspect().view!.moments.map((moment) => ({
      id: moment.id,
      pageRequestsSentence: moment.pageRequestsSentence,
    }))
    // Assert
    assert.deepEqual(moments, [
      {
        id: 'browser-session:1',
        pageRequestsSentence:
          "No request of the page to the application was observed between operation 2's input and this pause.",
      },
      {
        id: 'server-session:1',
        pageRequestsSentence:
          "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, no answer yet).",
      },
      {
        id: 'browser-session:2',
        pageRequestsSentence: 'Page requests were not recorded at this moment.',
      },
    ])
  } finally {
    await harness.close()
  }
})

// protects=the learner who reads the name of the recorded file on the selected step's link in a page's replay; fails_when=the link gets the path as it was saved, so a direction control in a file's name reorders its words; no_claim=how the page draws the link.
test('the Study view message of a reopened page replay names the file of each moment without the direction controls in its name', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const saved: ConfiguredStudy = JSON.parse(
      JSON.stringify(createOperationsStudy()).replaceAll(
        'src/theme.ts',
        'src/theme-\u202Etxt.ts',
      ),
    )
    const descriptor = saved.descriptor!
    const study = {
      ...saved,
      workspaceKey: library.workspaceKey,
      configurationHash: sha256(JSON.stringify(saved.configuration)),
      descriptor: {
        ...descriptor,
        citationContext: citationContext(descriptor.anchors),
      },
    }
    await library.saveStudy(study)
    await harness.reader.open()
    // Act
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: study.id,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === study.id &&
        !harness.reader.inspect().view!.loading,
      'the reopened study is selected',
      READER_RESULT_BOUND_MS,
    )
    // Assert
    assert.equal(
      harness.reader.inspect().view!.moments[0]?.sourcePath,
      'src/theme-txt.ts',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=AC 9 and decision D7 a study saved before format 26 (here format 8, whose pauses never kept the fact), reopened in the Study view, gives the pane no page request sentence at any moment, so it shows no "Page requests were not recorded at this moment." line for studies that could never hold one; fails_when=StudyWorkspace judges the moments by format 26 instead of the reopened study's own format, so every older replay says requests were not recorded at every moment; no_claim=the pane's drawing (Reader DOM check) and a real editor window (Task 5); stand-ins: the workspace harness's fake editor and the shared operations study fixture for a run saved before this cycle
test('the Study view message of a reopened replay saved before format 26 gives no moment a page request sentence', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = {
      ...createOperationsStudy(),
      workspaceKey: library.workspaceKey,
    }
    await library.saveStudy(study)
    await harness.reader.open()
    // Act
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: study.id,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === study.id &&
        !harness.reader.inspect().view!.loading,
      'the reopened format 8 study is selected',
      READER_RESULT_BOUND_MS,
    )
    const moments = harness.reader.inspect().view!.moments.map((moment) => ({
      id: moment.id,
      pageRequestsSentence: moment.pageRequestsSentence,
    }))
    // Assert
    assert.equal(study.version, 8)
    assert.deepEqual(moments, [
      { id: 'browser-session:1', pageRequestsSentence: undefined },
      { id: 'server-session:1', pageRequestsSentence: undefined },
      { id: 'browser-session:2', pageRequestsSentence: undefined },
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=AC 11 a stop's page request sentence appears in the replay only from that stop's recorded time: one millisecond before the browser stop and one before the server stop no moment is selected (before the first stop, and in the gap after the browser stop, whose recorded state is not carried forward, 4A), so no sentence shows; at each stop's own time its own sentence shows; fails_when=projectRecording selects a stop before its recorded time, so the line names a request the page had not sent at that moment, or carries the browser stop's sentence into the gap; no_claim=the pane's drawing (Reader DOM check); it pins projectRecording's existing selection by time for this field, so it is also shown red with a mutant that selects each stop one millisecond early
test('a replay shows a stop’s page request sentence from that stop’s recorded time, never earlier and never carried into a gap', () => {
  // Arrange
  const study = factsOnFirstTwoPauses(createOperationsStudy().workspaceKey)
  const context = validateRecordingContext(
    buildRecordingContext(study, [], 1, (text) => text),
    study.workspaceKey,
  )
  const index = recordingIndexOf(study)
  const sentenceAt = (positionMs: number): string | undefined => {
    const selected = projectRecording(index, context, positionMs).observation
    return selected
      ? pageRequestsNoteOf(selected, context.study.version).pageRequestsSentence
      : undefined
  }
  // Act
  const sentences = [1_999, 2_000, 3_999, 4_000].map(sentenceAt)
  // Assert
  assert.deepEqual(sentences, [
    undefined,
    "No request of the page to the application was observed between operation 2's input and this pause.",
    undefined,
    "Between operation 4's input and this pause, Codebook observed the page send 1 request to the application: POST /reception/bookings (40 ms after the input, no answer yet).",
  ])
})
