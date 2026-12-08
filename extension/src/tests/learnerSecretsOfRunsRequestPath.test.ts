import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { REPOSITORY_RUN_TIMEOUT_MS } from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { RepositoryBookStore } from '../repositoryBook'
import type { RuntimeControl } from '../runtime'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { StudyService } from '../service'
import { captureStudy } from '../utils/captureStudy'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'

const OPERATION_ACTION = 'repository-operation'
/** What the learner types for the password in the first run. */
const FIRST_RUN_SECRET = 'typed-in-first-run'
/** What the learner types for the password in the later run. */
const LATER_RUN_SECRET = 'typed-in-later-run'
/** The origin the stand-in application listens on. */
const APP_ORIGIN = 'http://localhost:4321'

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. @example plain(snapshot.pageRequests) */
function plain<Value>(value: Value): Value {
  // An absent field stays absent, so a missing fact fails the assertion that reads it.
  return value === undefined ? value : JSON.parse(JSON.stringify(value))
}

/**
 * Makes a version 3 run on the stand-in page with one password operation, whose browser stop pauses in the page's handler.
 * @param context - The test.
 * @param control - The control the run is made with; absent for a run that needs none.
 * @returns The harness; the run is not prepared.
 * @example const firstRun = await passwordRun(context)
 */
function passwordRun(context: TestContext, control?: RuntimeControl) {
  return configuredRuntimeHarness(context, control, [], {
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
}

/**
 * Builds the control a run is made with when it is started second: like the editor's environment, which makes each run with the control the service passes to createRuntime, it reads the service's secrets of every run through the control the service passed last.
 * @param context - The test.
 * @param serviceControls - The controls the service passed to createRuntime, in order.
 * @returns The run's control.
 * @example const laterRun = await passwordRun(context, forwardingControl(context, serviceControls))
 */
function forwardingControl(
  context: TestContext,
  serviceControls: readonly (RuntimeControl | undefined)[],
): RuntimeControl {
  const abort = new AbortController()
  context.after(() => abort.abort())
  return {
    signal: abort.signal,
    deadlineAt: Date.now() + REPOSITORY_RUN_TIMEOUT_MS,
    preparationDeadlineAt: Date.now() + REPOSITORY_RUN_TIMEOUT_MS,
    learnerSecretsOfRuns: () =>
      serviceControls.at(-1)?.learnerSecretsOfRuns?.() ?? new Set(),
  }
}

/** The service and the book store a test makes, torn down by the hook {@link serviceTeardown} registers. */
type ServiceParts = { service?: StudyService; books?: RepositoryBookStore }

/**
 * Registers the teardown of the service a test makes later, before any run is made: node:test runs after hooks in the order they were registered, so the service shuts down while the runs' folders still exist, and they are removed after it.
 * @param context - The test.
 * @returns The holder {@link serviceOfRuns} fills.
 * @example const parts = serviceTeardown(context)
 */
function serviceTeardown(context: TestContext): ServiceParts {
  const parts: ServiceParts = {}
  context.after(async () => {
    await parts.service?.shutdown()
    parts.books?.dispose()
  })
  return parts
}

/**
 * Makes a real {@link StudyService} over the first run's repository whose environment hands out the given runs in order, and the library its studies are saved in.
 * @param parts - The holder whose teardown the test registered before its runs ({@link serviceTeardown}); the service and the book store are put into it.
 * @param repository - The harness whose repository and cited sources the service opens.
 * @param runs - The runs createRuntime returns, first to last.
 * @param serviceControls - The controls the service passed to createRuntime, in order.
 * @returns The service and the library.
 * @example const { service } = await serviceOfRuns(parts, firstRun, [firstRun, laterRun], serviceControls)
 */
async function serviceOfRuns(
  parts: ServiceParts,
  repository: ConfiguredRuntimeHarness,
  runs: readonly ConfiguredRuntimeHarness[],
  serviceControls: (RuntimeControl | undefined)[],
) {
  const library = new LearningLibrary(
    join(repository.directory, '.learning'),
    '0'.repeat(64),
  )
  const books = new RepositoryBookStore(repository.sources, library)
  parts.books = books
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
          anchors: repository.definition.descriptor.anchors,
          observations: [],
        },
      ],
      edges: [],
    },
  })
  const service = new StudyService(
    {
      workspace: repository.directory,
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
      createRuntime: async (_directory, _definition, control) => {
        serviceControls.push(control)
        return runs[serviceControls.length - 1]!.run
      },
    },
    join(repository.directory, '.service'),
  )
  parts.service = service
  service.repository = books
  return { service, library }
}

// Value: protects=a secret the learner typed in an earlier run of the same service never stays in a request path a later run keeps (Cycle 0167 ship review pass 1, outside voice; pass 3, D19: any cut hides the whole path): the later run's pageRequests fact, its sentence and the study saved from it read such a path as `/[masked]`, as the service's chat answers already mask the secret; fails_when=a run cuts its request paths only at its own secrets, so `/search/typed-in-first-run/results` is kept in the later run's fact and, since facts are not masked again at save (Issue 421 decision D8), in the saved study the replay shows, or a part of the path is kept (`/search/[masked]` before D19); why_new=every earlier request path test runs one run; seam=forwardingControl stands in for the editor's environment, which makes the run with the control the service passes to createRuntime; no_claim=a real page (the harness stands in for it) and the apiRequest fact (apiServerRunPauses.test.ts drives it from the same control)
test('a secret typed in an earlier run of the service hides the request path a later run keeps, in its fact and in the saved study', async (context) => {
  // Arrange: two runs of one service; the learner types a password in the first, which is then stopped
  const parts = serviceTeardown(context)
  const serviceControls: (RuntimeControl | undefined)[] = []
  const firstRun = await passwordRun(context)
  const laterRun = await passwordRun(
    context,
    forwardingControl(context, serviceControls),
  )
  const { service, library } = await serviceOfRuns(
    parts,
    firstRun,
    [firstRun, laterRun],
    serviceControls,
  )
  const first = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'first',
    configuration: firstRun.definition.configuration,
  })
  await service.record(first).preparation
  service.action(
    { ...first, key: 'one', action: OPERATION_ACTION },
    { learnerSecret: FIRST_RUN_SECRET },
  )
  await waitUntil(
    () => firstRun.run.learnerSecrets.has(FIRST_RUN_SECRET),
    'the first run took the typed secret',
  )
  await service.stop(first)
  const later = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'later',
    configuration: laterRun.definition.configuration,
  })
  const laterRecord = service.record(later)
  await laterRecord.preparation
  // Act: the learner types another password in the later run, and the page requests a path that holds the first run's secret
  const releaseRead = laterRun.holdCallFrameEvaluations()
  service.action(
    { ...later, key: 'one', action: OPERATION_ACTION },
    { learnerSecret: LATER_RUN_SECRET },
  )
  await waitUntil(
    () => laterRun.callFrameEvaluations() > 0,
    'the later run’s browser pause is being read',
  )
  const inputDispatched = laterRun.run
    .view()
    .events.find((event) => event.type === 'input.dispatched')!
  laterRun.pageRequest.start(
    'search-1',
    `${APP_ORIGIN}/search/${FIRST_RUN_SECRET}/results`,
    'Fetch',
    'main',
    'GET',
    Date.parse(inputDispatched.wallTime) / 1000,
  )
  releaseRead()
  await waitUntil(
    () => laterRun.run.view().snapshots.length === 1,
    'the later run’s committed browser pause',
  )
  const study = await captureStudy(service, laterRecord, library.workspaceKey)
  // Assert: the live fact, then the study saved from it
  const fact = plain(laterRun.run.view().snapshots[0]!.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => request.path),
    ['/[masked]'],
  )
  assert.equal(fact.sentence.includes(FIRST_RUN_SECRET), false)
  assert.ok(study)
  assert.deepEqual(
    study.observations.map((observation) => {
      const saved = plain(observation.pageRequests)
      return saved?.available && saved.requests.map((request) => request.path)
    }),
    [['/[masked]']],
  )
  assert.equal(JSON.stringify(study).includes(FIRST_RUN_SECRET), false)
})

/** What the learner types for the password in the first run of the test below: it holds a `..` segment, which the URL parser removes from every path it parses. */
const DOT_SEGMENT_SECRET = 'plain/../words'

// Value: protects=the documented limit of a learner secret that holds a `.` or `..` segment, pinned as specified behavior (Issue 421 decision D20, finding codex-structured-p2#P1-7): the URL parser removes such segments, so the secret cannot be looked for in a parsed path, and after it was typed in one run of a service every request path a later run of that service keeps reads `/[masked]`, in the later run's fact and in the study saved from it, even a path that holds no part of it; fails_when=a dot-segment secret stops hiding every path (the cut treats it as not found), or a later run stops reading the earlier run's secrets, so `/dashboard/invoices` is kept while the service holds a secret no path can be searched for; why_new=the dot-segment rows of pageRequestLog.test.ts give one log the secret directly, and no test held the limit across runs of one service; seam=forwardingControl stands in for the editor's environment, as in the test above; no_claim=that the limit costs nothing (every path of the service's later runs reads `/[masked]` while the secret is held), and a real page (the harness stands in for it)
test('after a secret holding a dot segment was typed in one run of the service, a request path of a later run reads /[masked]', async (context) => {
  // Arrange: two runs of one service; the learner types a password holding a `..` segment in the first, which is then stopped
  const parts = serviceTeardown(context)
  const serviceControls: (RuntimeControl | undefined)[] = []
  const firstRun = await passwordRun(context)
  const laterRun = await passwordRun(
    context,
    forwardingControl(context, serviceControls),
  )
  const { service, library } = await serviceOfRuns(
    parts,
    firstRun,
    [firstRun, laterRun],
    serviceControls,
  )
  const first = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'first',
    configuration: firstRun.definition.configuration,
  })
  await service.record(first).preparation
  service.action(
    { ...first, key: 'one', action: OPERATION_ACTION },
    { learnerSecret: DOT_SEGMENT_SECRET },
  )
  await waitUntil(
    () => firstRun.run.learnerSecrets.has(DOT_SEGMENT_SECRET),
    'the first run took the typed secret',
  )
  await service.stop(first)
  const later = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'later',
    configuration: laterRun.definition.configuration,
  })
  const laterRecord = service.record(later)
  await laterRecord.preparation
  // Act: the learner types another password in the later run, and the page requests a path that holds no part of either secret
  const releaseRead = laterRun.holdCallFrameEvaluations()
  service.action(
    { ...later, key: 'one', action: OPERATION_ACTION },
    { learnerSecret: LATER_RUN_SECRET },
  )
  await waitUntil(
    () => laterRun.callFrameEvaluations() > 0,
    'the later run’s browser pause is being read',
  )
  const inputDispatched = laterRun.run
    .view()
    .events.find((event) => event.type === 'input.dispatched')!
  laterRun.pageRequest.start(
    'invoices-1',
    `${APP_ORIGIN}/dashboard/invoices`,
    'Fetch',
    'main',
    'GET',
    Date.parse(inputDispatched.wallTime) / 1000,
  )
  releaseRead()
  await waitUntil(
    () => laterRun.run.view().snapshots.length === 1,
    'the later run’s committed browser pause',
  )
  const study = await captureStudy(service, laterRecord, library.workspaceKey)
  // Assert: the live fact, then the study saved from it
  const fact = plain(laterRun.run.view().snapshots[0]!.pageRequests)
  assert.ok(fact?.available)
  assert.deepEqual(
    fact.requests.map((request) => request.path),
    ['/[masked]'],
  )
  assert.ok(study)
  assert.deepEqual(
    study.observations.map((observation) => {
      const saved = plain(observation.pageRequests)
      return saved?.available && saved.requests.map((request) => request.path)
    }),
    [['/[masked]']],
  )
})
