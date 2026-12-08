import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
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
 * Starts a version 3 study through a real {@link StudyService} on the run harness, with one password operation whose browser stop pauses in the page's handler, and waits until the run is prepared, before any operation is sent.
 * Why it exists: the study is saved by the service from the real run, both before its first pause and at it.
 * @param context - The test.
 * @param extra - Further harness options (a Vite run whose mask knows its env-file values).
 * @returns The service, the run's start receipt and record, the library the study is saved in and the harness.
 * @example const { service, record } = await runBeforeItsFirstPause(context)
 */
async function runBeforeItsFirstPause(
  context: TestContext,
  extra: Partial<Parameters<typeof configuredRuntimeHarness>[3]> = {},
) {
  let service: StudyService | undefined, books: RepositoryBookStore | undefined
  context.after(async () => {
    await service?.shutdown()
    books?.dispose()
  })
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    ...extra,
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
  return { service, receipt, record, library, harness }
}

/**
 * Runs a version 3 study through a real {@link StudyService} on the run harness: the learner types a password at operation 1, whose browser stop pauses in the page's handler, and while that pause is read the page's search request for the typed text arrives, sent at the operation's input.
 * Why it exists: the agent reads the pause's `pageRequests` through the service's resources and the study is saved by the service; both need the real run and the real service together.
 * @param context - The test.
 * @param request.path - The path of the page's request; by default the search for the typed text.
 * @param request.extra - Further harness options ({@link runBeforeItsFirstPause}).
 * @returns The service, the run's record, the library the study is saved in and the harness, with the browser pause committed.
 * @example const { service, record } = await pausedRunWithSearchRequest(context)
 */
async function pausedRunWithSearchRequest(
  context: TestContext,
  request: {
    path?: string
    extra?: Partial<Parameters<typeof configuredRuntimeHarness>[3]>
  } = {},
) {
  const { service, receipt, record, library, harness } =
    await runBeforeItsFirstPause(context, request.extra)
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
    `${APP_ORIGIN}${request.path ?? `/search/${SECRET}`}`,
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

// Value: protects=AC 7 the agent finds the same pageRequests fact on all three surfaces it reads a pause by (the snapshot resource, the inspection resource and the run resource's observations[] that codebook_continue returns), with a request path that holds the learner's secret read as `/[masked]` on each (Cycle 0167 ship review pass 3, D19); fails_when=a surface lacks the fact, carries another copy of it, shows the typed secret, or keeps a part of the path (`/search/[masked]` before D19); no_claim=the MCP transport (the resources are read through the service, as codebook_read_resource does) and a real page (the harness stands in for it)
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
    [['GET', '/[masked]', 'unanswered']],
  )
  assert.match(
    fact.sentence,
    /^Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET \/\[masked\] \(\d+ ms after the input, no answer yet\)\.$/,
  )
  for (const [surface, text] of [
    ['snapshot resource', snapshotText],
    ['inspection resource', inspectionPage.content],
    ['run resource', runText],
  ] as const)
    assert.equal(text.includes(SECRET), false, `${surface} holds the secret`)
})

// Value: protects=Cycle 0167 AC 2 a study saved from a real run whose pause carries pageRequests is format 26, holds the pause's own fact key for key (the typed secret masked in its path), still saves no preparationRequest, is written as .study.v26.json with its .study.meta.v26.json and is listed as v26; fails_when=captureStudy drops the fact, changes it, keeps the study at its base format 7, or the library writes or lists another format; no_claim=the replay of the saved study (studyFormat26.test.ts and Task 2) and a real page (the harness stands in for it)
test('a study saved from a pause with pageRequests is format 26 and keeps the pause’s fact', async (context) => {
  // Arrange
  const { service, record, library, harness } =
    await pausedRunWithSearchRequest(context)
  const fact = plain(harness.run.view().snapshots[0]!.pageRequests)
  // Act
  const study = await captureStudy(service, record, library.workspaceKey)
  assert.ok(study)
  await library.saveStudy(study)
  const files = (await readdir(library.directory)).filter((name) =>
    name.startsWith(study.id),
  )
  const listed = (await library.list()).map((entry) => entry.format)
  // Assert: the saved study, then the live pause it was saved from, which carried the fact
  assert.equal(study.version, 26)
  assert.deepEqual(
    study.observations.map((observation) => plain(observation.pageRequests)),
    [fact],
  )
  assert.equal(fact?.available, true)
  assert.deepEqual(
    study.observations.map(
      (observation) => 'preparationRequest' in observation,
    ),
    [false],
  )
  assert.equal(JSON.stringify(study).includes(SECRET), false)
  assert.doesNotThrow(() => configuredStudySchema.parse(study))
  assert.deepEqual(files.sort(), [
    `${study.id}.study.meta.v26.json`,
    `${study.id}.study.v26.json`,
  ])
  assert.deepEqual(listed, ['v26'])
})

// Value: protects=a study of a real Vite run whose mask hides an env-file value that starts a request path (`VITE_API_BASE=/api/v1`) saves, as format 26 with the pause's fact, its path reading `/[masked]` with the leading "/" (Cycle 0167 review: captureStudy threw a ZodError at that checkpoint and at every later one, "History not saved"; ship review pass 3, D19: a path any mask touches reads `/[masked]` whole); fails_when=the run keeps the path as `[masked]/invoices`, so the save throws, drops the fact or keeps the study at its base format, or keeps a part of the path (`/[masked]/invoices` before D19); why_new=the service test above runs with no env value in the run's mask; seam=maskedValues stands in for the launcher's env-file values; no_claim=a real Vite launcher and page (the harness stands in for both)
test('a study of a Vite run whose mask hides the start of a request path saves as format 26 with the fact', async (context) => {
  // Arrange
  const { service, record, library, harness } =
    await pausedRunWithSearchRequest(context, {
      path: '/api/v1/invoices',
      extra: { adapter: 'vite-dev', maskedValues: ['/api/v1'] },
    })
  const fact = plain(harness.run.view().snapshots[0]!.pageRequests)
  // Act
  const study = await captureStudy(service, record, library.workspaceKey)
  assert.ok(study)
  await library.saveStudy(study)
  const listed = (await library.list()).map((entry) => entry.format)
  // Assert: the saved study, then the live pause it was saved from
  assert.equal(study.version, 26)
  assert.deepEqual(
    study.observations.map((observation) => plain(observation.pageRequests)),
    [fact],
  )
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => [request.method, request.path]),
    [['GET', '/[masked]']],
  )
  assert.match(
    fact.sentence,
    /^Between operation 1's input and this pause, Codebook observed the page send 1 request to the application: GET \/\[masked\] \(\d+ ms after the input, no answer yet\)\.$/,
  )
  assert.deepEqual(listed, ['v26'])
})

// Value: protects=Cycle 0167 AC 4 and decision D3 a study of the same real run saved before any pause, so no observation holds a fact, keeps its base format 7 and its .study.v7.json file; fails_when=format 26 is chosen by configuration (every version 3 study turns 26 and Codebook 0.2.162.0 lists it as newer) or a study without the fact gains the key; no_claim=new behavior (it pins unchanged behavior, shown red with a mutant that returns 26 for every version 3 configuration) and a pause before the entry load (pageRequestsRun.test.ts pins that such a pause carries no fact)
test('a study of the same run saved before any pause holds no fact and keeps format 7', async (context) => {
  // Arrange
  const { service, record, library } = await runBeforeItsFirstPause(context)
  // Act
  const study = await captureStudy(service, record, library.workspaceKey)
  assert.ok(study)
  await library.saveStudy(study)
  const files = (await readdir(library.directory)).filter((name) =>
    name.startsWith(study.id),
  )
  // Assert
  assert.equal(study.version, 7)
  assert.equal(JSON.stringify(study).includes('pageRequests'), false)
  assert.deepEqual(files.sort(), [
    `${study.id}.study.meta.v7.json`,
    `${study.id}.study.v7.json`,
  ])
})
