import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { configuredStudySchema } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { RepositoryBookStore } from '../repositoryBook'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { StudyService } from '../service'
import { captureStudy } from '../utils/captureStudy'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'

const SECRET = 'typed-by-learner'
/** The origin the stand-in application listens on. */
const APP_ORIGIN = 'http://localhost:4321'

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. @example plain(snapshot.pageRequests) */
function plain<Value>(value: Value): Value {
  // An absent field stays absent, so a missing fact fails the assertion that reads it.
  return value === undefined ? value : JSON.parse(JSON.stringify(value))
}

/** Reads the text of a JSON resource the service answers. @example await resourceText(service, uri) */
async function resourceText(service: StudyService, uri: string) {
  const resource = await readResource(service, uri)
  assert.ok('text' in resource)
  return resource.text
}

/**
 * Runs a version 3 study through a real {@link StudyService} on the run harness: the learner types a password at operation 1, whose browser stop pauses in the page's handler, and while that pause is read the page's search request for the typed text arrives, sent at the operation's input.
 * Why it exists: the agent reads the pause's `pageRequests` through the service's resources and the study is saved by the service; both need the real run and the real service together.
 * @param context - The test.
 * @returns The service, the run's record, the library the study is saved in and the harness, with the browser pause committed.
 * @example const { service, record } = await pausedRunWithSearchRequest(context)
 */
async function pausedRunWithSearchRequest(context: TestContext) {
  let service: StudyService | undefined, books: RepositoryBookStore | undefined
  context.after(async () => {
    await service?.shutdown()
    books?.dispose()
  })
  const harness = await configuredRuntimeHarness(context, undefined, [], {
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
  const releaseRead = harness.holdCallFrameEvaluations()
  service.action(
    { ...receipt, key: 'one', action: 'repository-operation' },
    { learnerSecret: SECRET },
  )
  await waitUntil(
    () => harness.callFrameEvaluations() > 0,
    'the browser pause is being read',
  )
  // The request is timed at the operation's input, which comes before the pause's own time however the clock's milliseconds fall.
  const inputDispatched = harness.run
    .view()
    .events.find((event) => event.type === 'input.dispatched')!
  harness.pageRequest.start(
    'search-1',
    `${APP_ORIGIN}/search/${SECRET}`,
    'Fetch',
    'main',
    'GET',
    Date.parse(inputDispatched.wallTime) / 1000,
  )
  releaseRead()
  await waitUntil(
    () => harness.run.view().snapshots.length === 1,
    'the committed browser pause',
  )
  return { service, record, library, harness }
}

// Value: protects=AC 7 the agent finds the same pageRequests fact on all three surfaces it reads a pause by (the snapshot resource, the inspection resource and the run resource's observations[] that codebook_continue returns), with the learner's secret in a request path masked on each; fails_when=a surface lacks the fact, carries another copy of it, or shows the typed secret; no_claim=the MCP transport (the resources are read through the service, as codebook_read_resource does) and a real page (the harness stands in for it)
test('the snapshot, inspection and run resources carry the same pageRequests fact with the typed secret masked in its path', async (context) => {
  // Arrange
  const { service, record, harness } = await pausedRunWithSearchRequest(context)
  const observation = service.state(record).observations[0]!
  // Act
  const snapshotText = await resourceText(service, observation.snapshotUri)
  const inspectionPage = JSON.parse(
    await resourceText(service, observation.inspectionUri),
  )
  const runText = await resourceText(service, service.uri(record.id))
  // Assert
  assert.equal(inspectionPage.complete, true)
  const fact = plain(harness.run.view().snapshots[0]!.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    {
      snapshotResource: JSON.parse(snapshotText).pageRequests,
      inspectionResource: JSON.parse(inspectionPage.content).pageRequests,
      runResource: JSON.parse(runText).observations[0].pageRequests,
    },
    { snapshotResource: fact, inspectionResource: fact, runResource: fact },
  )
  assert.deepEqual(
    fact.requests.map((request) => [
      request.method,
      request.path,
      request.state,
    ]),
    [['GET', '/search/[masked]', 'unanswered']],
  )
  assert.match(
    fact.sentence,
    /^Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET \/search\/\[masked\] \(\d+ ms after the input, no answer yet\)\.$/,
  )
  for (const [surface, text] of [
    ['snapshot resource', snapshotText],
    ['inspection resource', inspectionPage.content],
    ['run resource', runText],
  ] as const)
    assert.equal(text.includes(SECRET), false, `${surface} holds the secret`)
})

// Value: protects=AC 8 the live pageRequests fact is never saved: a study saved from a run whose pause carries it has no pageRequests in any observation, parses with the strict study schema and keeps the format the same run saves without the fact (7, as on f59d38348); fails_when=the saved observation keeps pageRequests, the strict parse refuses the study, or the format number changes; no_claim=the replay of the saved study (its tests are unchanged) and a real page (the harness stands in for it)
test('a study saved from a pause with pageRequests holds no pageRequests and keeps its format', async (context) => {
  // Arrange
  const { service, record, library, harness } =
    await pausedRunWithSearchRequest(context)
  // Act
  const study = await captureStudy(service, record, library.workspaceKey)
  // Assert: the saved study, then the live pause it was saved from, which carried the fact
  assert.ok(study)
  assert.deepEqual(
    study.observations.map((observation) => 'pageRequests' in observation),
    [false],
  )
  assert.doesNotThrow(() => configuredStudySchema.parse(study))
  assert.equal(study.version, 7)
  assert.equal(
    plain(harness.run.view().snapshots[0]!.pageRequests)?.available,
    true,
  )
})
