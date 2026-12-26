import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'

import {
  NODE_SERVER_HISTORY_DIRECTORY,
  NODE_TEST_HISTORY_DIRECTORY,
  RECORDING_CONTEXT_FILE,
} from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { RecordingStore } from '../recordingStore'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { recordedInspectionsOfObservation } from '../utils/recordedInspectionsOfObservation'

import { createHarness } from './helpers'
import { workspaceHarness } from './studyWorkspaceHarness'
import { createConfiguredStudy } from './utils/createConfiguredStudy'
import {
  leaveStopsAsOlder,
  OPAQUE_ID,
  withMaskedPlace,
} from './utils/olderRecording'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'
import { writeServerHistory } from './utils/sealedServerHistory'
import {
  openServerReplay,
  repositoryOf,
  workspaceKeyOf,
} from './utils/serverWorkspaceHarness'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

type Service = Parameters<typeof readResource>[0]

/** Reads what the chat gets for an address, as text. */
async function chatReads(service: Service, uri: string): Promise<string> {
  const resource = await readResource(service, uri)
  assert.ok('text' in resource)
  const page = JSON.parse(resource.text) as { content?: string }
  return page.content ?? resource.text
}

// Value: protects=the learner's session id in a test replay recorded before inspections were masked by their place: the editor's Variables view, the summary's event list, the figures and the chat; fails_when=a surface shows the inspected text although the debugger's own variables hide its place, an ordinary value beside it is hidden too, or the learner's recording is written again; why_new=0.2.196, a value behind a masked place; seam=the journal is written as an older Codebook left it
test('a test replay recorded with a value from a masked place shows it masked on every surface, and its file stays as it is', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const { studyId } = await saveTwoStopNodeHistory(store)
    const journal = await leaveStopsAsOlder(
      join(store.learningDirectory, NODE_TEST_HISTORY_DIRECTORY, studyId),
      (stop) => ({
        ...stop,
        facts: [
          {
            path: 'entry.value.id',
            mode: 'value',
            display: `'${OPAQUE_ID}'`,
            type: 'string',
          },
          { path: 'entry.value.id', mode: 'type', display: 'string' },
          { path: 'card.id', mode: 'value', display: '7', type: 'number' },
          {
            path: 'order.customer.name',
            mode: 'value',
            display: "'ada'",
            type: 'string',
          },
        ],
        debuggerSnapshot: withMaskedPlace(stop.debuggerSnapshot),
      }),
    )
    const recorded = await journal()
    const baseUri = `codebook://node-history/${studyId}`
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: {
        question: 'Which entry is read?',
        title: 'Entry',
        summary: 'The test reads one entry.',
        participants: [{ id: 'test', label: 'Theme test' }],
        steps: [
          {
            id: 'result',
            from: 'test',
            to: 'test',
            label: 'Finish test',
            explanation: 'The test passes.',
            evidence: 'observed',
            reference: { type: 'result', sequence: 5 },
          },
        ],
      },
      explainers: [
        {
          id: 'values',
          kind: 'carry',
          title: 'What is read',
          point: 'An entry and a card.',
          steps: [
            { stop: 2, fact: 'entry.value.id', label: 'Entry' },
            { stop: 2, fact: 'card.id', label: 'Card' },
          ],
        },
      ],
    })

    // Act
    const events = await chatReads(harness.service, `${baseUri}/events`)
    const detail = await chatReads(harness.service, `${baseUri}/events/2`)
    await openServerReplay(harness, studyId)
    const inspections = harness.historicalDebugPresentations.at(-1)?.inspections
    const view = lastView(harness)
    const [figure] = view?.nodeHistoryFigures?.figures ?? []

    const shownStop = view?.nodeHistory?.entries.find(
      ({ sequence }) => sequence === 2,
    )

    // Assert
    const shownFacts = [
      {
        path: 'entry.value.id',
        mode: 'value',
        display: '[masked]',
        type: 'string',
      },
      { path: 'entry.value.id', mode: 'type', display: 'string' },
      { path: 'card.id', mode: 'value', display: '7', type: 'number' },
      {
        path: 'order.customer.name',
        mode: 'value',
        display: "'ada'",
        type: 'string',
      },
    ]
    assert.deepEqual(
      {
        chatEvents: JSON.parse(events)[1].facts,
        chatDetail: JSON.parse(detail).facts,
        recordedInspections: inspections,
        eventList: shownStop?.type === 'stop' && shownStop.facts,
        figure:
          figure?.kind === 'carry' && figure.steps.map(({ cell }) => cell.text),
      },
      {
        chatEvents: shownFacts,
        chatDetail: shownFacts,
        recordedInspections: shownFacts,
        eventList: shownFacts,
        figure: ['[masked]', '7'],
      },
    )
    assert.equal(JSON.stringify(view).includes(OPAQUE_ID), false)
    assert.equal(await journal(), recorded)
  } finally {
    await harness.close()
  }
})

// Value: protects=the same id in a server replay, whose stops keep their facts by name as script, Rust, Swift and Bash replays do; fails_when=the server's own reader, its replay model or its event list reads the facts past the mask; why_new=0.2.196, a value behind a masked place; seam=the journal is written as an older Codebook left it
test('a server replay recorded with a value from a masked place shows it masked on every surface, and its file stays as it is', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { header, sequences } = await writeServerHistory(
      repositoryOf(harness),
      { workspaceKey: workspaceKeyOf(harness) },
    )
    const journal = await leaveStopsAsOlder(
      join(
        harness.service.nodeHistoryStore!.learningDirectory,
        NODE_SERVER_HISTORY_DIRECTORY,
        header.studyId,
      ),
      (stop) => ({
        ...stop,
        facts: {
          'value:entry.value.id': `'${OPAQUE_ID}'`,
          'type:entry.value.id': 'string',
          'value:card.id': '7',
        },
        debuggerSnapshot: withMaskedPlace(stop.debuggerSnapshot),
      }),
    )
    const recorded = await journal()
    const [stop = 0] = sequences.stops
    const baseUri = `codebook://node-history/${header.studyId}`

    // Act
    const events = await chatReads(harness.service, `${baseUri}/events`)
    const detail = await chatReads(harness.service, `${baseUri}/events/${stop}`)
    await openServerReplay(harness, header.studyId)
    const presented = harness.historicalDebugPresentations.findLast(
      ({ inspections }) => inspections?.length,
    )

    // Assert
    const shownFacts = {
      'value:entry.value.id': '[masked]',
      'type:entry.value.id': 'string',
      'value:card.id': '7',
    }
    assert.deepEqual(
      {
        chatEvents: JSON.parse(events).find(
          ({ sequence }: { sequence: number }) => sequence === stop,
        ).facts,
        chatDetail: JSON.parse(detail).facts,
        recordedInspections: presented?.inspections,
        isShownPlain: JSON.stringify(lastView(harness)).includes(OPAQUE_ID),
      },
      {
        chatEvents: shownFacts,
        chatDetail: shownFacts,
        recordedInspections: [
          { path: 'entry.value.id', mode: 'value', display: '[masked]' },
          { path: 'entry.value.id', mode: 'type', display: 'string' },
          { path: 'card.id', mode: 'value', display: '7' },
        ],
        isShownPlain: false,
      },
    )
    assert.equal(await journal(), recorded)
  } finally {
    await harness.close()
  }
})

// Value: protects=the same id in a browser recording, where the chat's explanation can cite the inspected value: the editor's Variables view, the chat's context and its learning resource; fails_when=the value or its citation is read past the mask, or the recording's files are written again; why_new=0.2.196, a value behind a masked place; seam=the study is saved as an older Codebook captured it
test('a browser recording with a value from a masked place shows it masked to the debugger and the chat, and its files stay as they are', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const directory = await mkdtemp(join(tmpdir(), 'codebook-masked-browser-'))
  context.after(() => removeTestFolder(directory))
  const study = createConfiguredStudy()
  const observation = study.observations[0]!
  observation.debugger = withMaskedPlace({
    version: 1,
    frames: [
      {
        name: 'applyTheme',
        line: observation.source.line,
        column: 1,
        source: {
          name: 'src/theme.ts',
          text: observation.source.text,
          hash: observation.source.hash,
          line: observation.source.line,
        },
        scopes: [],
      },
    ],
    variables: [],
    limitations: [],
  })
  study.configuration.inspections = [
    { path: 'card.id', mode: 'value', required: true },
    { path: 'entry.value.id', mode: 'value', required: false },
  ]
  study.configurationHash = sha256(JSON.stringify(study.configuration))
  observation.values = {
    'value:card.id': 7,
    'value:entry.value.id': OPAQUE_ID,
  }
  observation.unavailableValues = []
  observation.interpretations[0]!.facts = [
    { path: 'value:entry.value.id', value: OPAQUE_ID },
  ]
  const library = new LearningLibrary(directory, study.workspaceKey)
  const store = new RecordingStore(directory, study.workspaceKey)
  await library.saveStudy(study)
  const writer = await store.start(
    {
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: '99999999-9999-4999-8999-999999999999',
      profile: 'repository-browser',
      sourceBuild: {
        revision: 'unit-fixture',
        dirty: false,
        sourceHash: sha256('build'),
      },
    },
    0,
  )
  await writer.finish(5000)
  const { hash } = await store.saveContext(
    buildRecordingContext(study, [], 1, (text) => text),
  )
  const files = await readdir(directory, { recursive: true })
  const contextFile = join(
    directory,
    files.find((file) => file.endsWith(RECORDING_CONTEXT_FILE)) ?? '',
  )
  const recorded = await readFile(contextFile, 'utf8')
  harness.service.recordings = store
  const contextUri = `codebook://${harness.service.instanceId}/studies/${study.id}/recording/context/${hash}`

  // Act
  const whole = await chatReads(harness.service, contextUri)
  const learning = await chatReads(harness.service, `${contextUri}/learning`)
  const shown = (await store.readContext(study.id)).context.study
    .observations[0]
  const inspections = recordedInspectionsOfObservation(shown)

  // Assert
  const readsOf = (text: string) => ({
    isShownPlain: text.includes(OPAQUE_ID),
    isValueMasked: text.includes('"value:entry.value.id":"[masked]"'),
    isCitationMasked: text.includes('"value":"[masked]"'),
    isOrdinaryShown: text.includes('"value:card.id":7'),
  })
  const masked = {
    isShownPlain: false,
    isValueMasked: true,
    isCitationMasked: true,
    isOrdinaryShown: true,
  }
  assert.deepEqual(
    {
      chatContext: readsOf(whole),
      chatLearning: readsOf(learning),
      recordedInspections: inspections,
    },
    {
      chatContext: masked,
      chatLearning: masked,
      recordedInspections: [
        { path: 'card.id', mode: 'value', display: '7', type: 'number' },
        {
          path: 'entry.value.id',
          mode: 'value',
          display: '"[masked]"',
          type: 'string',
        },
      ],
    },
  )
  assert.equal(recorded.includes(OPAQUE_ID), true)
  assert.equal(await readFile(contextFile, 'utf8'), recorded)
})
