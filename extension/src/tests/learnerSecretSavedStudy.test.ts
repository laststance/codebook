import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import { RepositoryBookStore } from '../repositoryBook'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { StudyService } from '../service'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { captureStudy } from '../utils/captureStudy'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { readEvidenceText } from './utils/readEvidenceText'

const SECRET = 'typed-by-learner'

/** Runs a version 3 study whose password the learner typed, on the controlled runtime, until its first stop is committed. */
async function pausedSecretRun(
  context: TestContext,
  captured: { secret: string; value: string | number | boolean } = {
    secret: SECRET,
    value: SECRET,
  },
  withCrossOriginFrame = false,
) {
  let service: StudyService | undefined, books: RepositoryBookStore | undefined
  context.after(async () => {
    await service?.shutdown()
    books?.dispose()
  })
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    capturedValue: captured.value,
    consultSecretFrameGate: withCrossOriginFrame,
    operations: {
      operations: [
        {
          kind: 'text',
          title: 'Password',
          selector: '#password',
          secret: 'ask-learner',
        },
      ],
      stopOperations: [1],
      controls: { '#password': { tagName: 'input', type: 'password' } },
    },
  })
  const library = new LearningLibrary(
    join(harness.directory, '.learning'),
    '0'.repeat(64),
  )
  books = new RepositoryBookStore(harness.sources, library)
  await books.publish({
    bookId: 'interface',
    expectedRevision: 0,
    key: 'article',
    document: {
      title: 'Interface',
      summary: 'Two citations.',
      nodes: [
        {
          id: 'theme',
          title: 'Theme',
          sections: [{ title: 'Theme', text: 'Source-derived explanation.' }],
          anchors: harness.definition.descriptor.anchors,
          observations: [],
        },
      ],
      edges: [],
    },
  })
  service = new StudyService(
    {
      workspace: harness.directory,
      host: {
        id: 'vscode',
        productVersion: 'test',
        apiVersion: 'test',
        commit: 'test',
      },
      build: {
        revision: 'controlled-runtime',
        dirty: false,
        sourceHash: '0'.repeat(64),
      },
      prerequisites: async () => ({ ready: true, missing: [] }),
      createRuntime: async () => harness.run,
    },
    join(harness.directory, '.service'),
  )
  service.repository = books
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'masked',
    configuration: harness.definition.configuration,
  })
  const record = service.record(receipt)
  await record.preparation
  // A frame from another origin is on screen when the secret is typed: the stop's image is withheld.
  if (withCrossOriginFrame) harness.setCrossOriginFrameDrawn(true)
  service.action(
    { ...receipt, key: 'one', action: 'repository-operation' },
    { learnerSecret: captured.secret },
  )
  await waitUntil(
    () => harness.run.view().snapshots.length === 1,
    'committed first stop',
  )
  return { service, record, receipt, library, harness }
}

// protects=ENG-4/CEO-S6: a value the page copied from the learner's secret is absent in plain form from the saved study, the recording context, the run resource, the journal and runtime.json, while the page received it; fails_when=any stored form keeps the copy; no_claim=restart and reopen from disk (learning library tests) and the real page, debugger and renderer: the controlled runtime stands in for them
test('a copy of the typed secret is masked in the saved study, the recording context, the run resource and the journal', async (context) => {
  // Arrange
  const { service, record, library, harness } = await pausedSecretRun(context)
  // Act
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  const recordingContext = buildRecordingContext(
    archive,
    harness.run.view().events,
    1,
    (text) => service.maskLearnerSecretsInText(text),
  )
  const journal = await readEvidenceText(harness.run.view().artifactDirectory)
  // Assert
  assert.deepEqual(harness.insertedTexts, [SECRET])
  assert.ok(journal.length > 0)
  for (const [name, text] of [
    ['saved study', JSON.stringify(archive)],
    ['recording context', JSON.stringify(recordingContext)],
    ['evidence journal and runtime.json', journal],
    ['run resource', JSON.stringify(service.state(record))],
  ] as const)
    assert.equal(text.includes(SECRET), false, `${name} holds the secret`)
  assert.match(JSON.stringify(archive), /\[masked\]/)
})

// protects=learner secret as a number: a digits-only secret the app converted with Number() is masked in the saved study's captured values and the run resource; fails_when=the inspected number 582104 reaches the saved study or the run resource unmasked; no_claim=the real debugger: the controlled runtime reports the number as the evaluated value
test('a digits-only secret the app turned into a number is masked in the saved study and the run resource', async (context) => {
  // Arrange
  const { service, record, library } = await pausedSecretRun(context, {
    secret: '582104',
    value: 582104,
  })
  // Act
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  // Assert
  const saved = JSON.stringify(archive)
  assert.equal(saved.includes('582104'), false, 'saved study holds the number')
  assert.equal(
    JSON.stringify(service.state(record)).includes('582104'),
    false,
    'run resource holds the number',
  )
  assert.match(saved, /\[masked\]/)
})

// protects=learner secret as a boolean: the secret "true" the app parsed into the boolean true is masked in the saved study's captured values; fails_when=the inspected boolean true reaches the saved study unmasked; no_claim=the real debugger: the controlled runtime reports the boolean as the evaluated value
test('a secret the app parsed into a boolean is masked in the saved study', async (context) => {
  // Arrange
  const { service, record, library } = await pausedSecretRun(context, {
    secret: 'true',
    value: true,
  })
  // Act
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  // Assert
  const saved = JSON.stringify(archive)
  assert.match(saved, /"value:nextTheme":"\[masked\]"/)
  assert.equal(/"value:nextTheme":true/.test(saved), false)
})

// protects=saving a partial run with a withheld image succeeds and keeps the reason, and the chat sees why the image is missing; fails_when=save throws on the new status, stores a generic 'No confirmed image' reason, or the run resource hides withheldReason; no_claim=the gate itself (the controlled runtime reports the withheld image)
test('a saved study keeps a withheld stop image as absent with its reason, and the run resource names the withheld image', async (context) => {
  // Arrange
  const { service, record, library } = await pausedSecretRun(
    context,
    undefined,
    true,
  )
  const sentence =
    'An image was withheld while a frame from another origin, whose content Codebook cannot read, was on screen after a secret was typed.'
  // Act
  const archive = await captureStudy(service, record, library.workspaceKey)
  const state = service.state(record)
  // Assert
  assert.ok(archive)
  const saved = archive.captures.find(
    (capture) => capture.phase === 'paused-browser',
  )
  assert.equal(saved?.status, 'absent')
  assert.equal(saved?.reason, sentence)
  const projected = state.captures.find(
    (capture) => capture.phase === 'paused-browser',
  )
  assert.equal(projected?.status, 'withheld')
  assert.equal(projected?.withheldReason, 'cross-origin-frame')
  assert.equal(projected?.uri, undefined)
  assert.equal(state.observations[0]?.imageWithheldReason, 'cross-origin-frame')
  assert.equal(state.observations[0]?.imageUri, undefined)
  assert.deepEqual(JSON.parse(JSON.stringify(state.withheldImages)), {
    crossOriginFrame: 1,
    secretNotVerified: 0,
  })
})
