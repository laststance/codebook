import assert from 'node:assert/strict'
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { buildExtensionObserved } from '../chromeExtensionObservation'
import { ExtensionOutputJournal } from '../chromeExtensionOutputJournal'
import { StudyError } from '../errors'
import { launchOwnedExtensionBrowser } from '../runtimeSupport/ownedExtensionBrowser'
import { createKnownValueMask } from '../utils/createKnownValueMask'
import { createLearnerSecretAsker } from '../utils/createLearnerSecretAsker'
import { createTypedSecretMask } from '../utils/createTypedSecretMask'
import { withEachLine } from '../utils/withEachLine'

import { createHarness } from './helpers'
import {
  createRunHarness,
  HARNESS_CONFIGURATION,
} from './utils/chromeExtensionRunHarness'
import { defer } from './utils/defer'
import { FakeChromeExtensionRuntime } from './utils/fakeChromeExtensionRuntime'
import {
  fakeOwnedChrome,
  type FakeOwnedChromeBehaviour,
} from './utils/fakeOwnedChrome'
import { removeTestFolder } from './utils/removeTestFolder'
import { chromeExtensionConfigurationOf } from './utils/startFakeChromeExtensionRun'
import {
  extensionMaterial,
  readExtensionEvents,
  recordTwoStops,
  startRecordedExtensionRun,
} from './utils/startRecordedExtensionRun'

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'

/** The declaration of the run harness with one value that the learner types. */
const WITH_TOKEN = {
  ...(HARNESS_CONFIGURATION as Record<string, unknown>),
  seed: { secrets: ['token'] },
} as never

/** Launches the owned browser over a fake Chrome, with a value for the key `token`. */
async function launchWithToken(
  context: TestContext,
  behaviour: Partial<FakeOwnedChromeBehaviour> = {},
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-typed-value-')),
  )
  context.after(() => removeTestFolder(root))
  const chrome = fakeOwnedChrome({
    loadedId: EXTENSION_ID,
    popupOpens: true,
    ...behaviour,
  })
  const launched = launchOwnedExtensionBrowser(
    {
      chromeExecutable: '/chrome/bin/chrome',
      profileRoot: root,
      owner: { hostname: 'workstation' },
      typedValues: new Map([['token', 'hunter2-"quoted"']]),
      run: {
        root: '/repo/extension',
        extensionId: EXTENSION_ID,
        surface: { kind: 'popup', path: 'popup.html' },
        surfaceUrl: `chrome-extension://${EXTENSION_ID}/popup.html`,
        workerPath: 'worker.js',
        seed: [
          {
            method: 'chrome.storage.local.set',
            arguments: [{ viewMode: 'popup' }],
            from: 'seed.storage',
          },
        ],
      },
    },
    chrome.dependencies,
  )
  return { chrome, launched }
}

test('the box for a stored value names its key, where the value goes and what a picture can show', async () => {
  // Arrange
  const shown: { title: string; prompt: string; password: boolean }[] = []
  const refusals: (string | undefined)[] = []
  const ask = createLearnerSecretAsker(
    async (options) => {
      shown.push(options)
      refusals.push(
        options.validateInput('abc'),
        options.validateInput('a   '),
        options.validateInput('abcd'),
      )
      return 'typed'
    },
    () => ({ token: null, cancel: () => undefined, dispose: () => undefined }),
  )
  // Act
  const answer = await ask(
    {
      runId: 'run-1',
      repository: 'link-saver',
      title: 'token',
      purpose: { storageKey: 'token' },
    },
    new AbortController().signal,
  )
  // Assert
  assert.equal(answer, 'typed')
  assert.equal(shown[0]?.title, 'link-saver · token')
  assert.equal(shown[0]?.password, true)
  assert.equal(
    shown[0]?.prompt,
    'Codebook stores this as chrome.storage.local "token" in the test browser, and deletes it with that browser when the run ends. The chat never sees it. A recorded picture in which the extension itself shows it will show it.',
  )
  assert.deepEqual(refusals, [
    'Codebook needs at least 4 characters to hide the value wherever it comes up again. Press Escape to start nothing.',
    'Codebook needs at least 4 characters to hide the value wherever it comes up again. Press Escape to start nothing.',
    undefined,
  ])
})

test('a typed value reaches the storage of the extension after its seed, and stands in no script text', async (context) => {
  // Arrange, Act
  const { chrome, launched } = await launchWithToken(context)
  const browser = await launched
  // Assert
  assert.deepEqual(chrome.seedCalls, [
    {
      method: 'chrome.storage.local.set',
      arguments: [{ viewMode: 'popup' }],
    },
    {
      method: 'chrome.storage.local.set',
      arguments: [{ token: 'hunter2-"quoted"' }],
    },
  ])
  const scripts = chrome.commands.flatMap(({ params }) =>
    [params.expression, params.functionDeclaration].filter(
      (text) => text !== undefined,
    ),
  )
  assert.equal(
    scripts.some((text) => String(text).includes('hunter2')),
    false,
  )
  await browser.close()
})

test('a typed value that Chrome does not store ends the start and names its key alone', async (context) => {
  // Arrange
  const { launched } = await launchWithToken(context, {
    chromeApi: {
      storage: {
        local: {
          set: async (values: Record<string, unknown>) => {
            if ('token' in values)
              throw new Error(`Quota exceeded for ${String(values.token)}`)
          },
        },
      },
    },
  })
  // Act
  const error = await launched.then(
    () => undefined,
    (failure: unknown) => failure,
  )
  // Assert
  assert.ok(error instanceof StudyError)
  assert.equal(error.code, 'SEED_NOT_APPLIED')
  assert.equal(
    error.message,
    'The typed values were not stored (seed.secrets: token). The manifest needs the permission storage, and chrome.storage.local has to take them.',
  )
})

test('the learner is asked once the declaration is known to be right, and before the test browser starts', async (context) => {
  // Arrange
  const asked: string[] = []
  const harness = createRunHarness({
    configuration: WITH_TOKEN,
    askStoredValues: async (keys) => {
      asked.push(
        `${keys.join()} · resolved ${harness.resolveInputs.length} · launched ${harness.log.includes('launch')}`,
      )
      return new Map([['token', 'hunter2-token']])
    },
  })
  context.after(() => harness.run.stop())
  // Act
  await harness.run.prepare()
  // Assert
  assert.deepEqual(asked, ['token · resolved 1 · launched false'])
  assert.equal(harness.run.view().phase, 'ready')
})

test('a box that the learner closes ends the start, and no browser was started', async () => {
  // Arrange
  const harness = createRunHarness({
    configuration: WITH_TOKEN,
    askStoredValues: async () => undefined,
  })
  // Act
  const error = await harness.run.prepare().then(
    () => undefined,
    (failure: unknown) => failure,
  )
  // Assert
  assert.ok(error instanceof StudyError)
  assert.equal(error.code, 'SEED_NOT_APPLIED')
  assert.equal(
    error.message,
    'The learner gave no value for seed.secrets (token), so no server and no browser was started.',
  )
  assert.equal(harness.log.includes('launch'), false)
  assert.equal(harness.run.view().phase, 'failed')
})

test('the time in which the learner looks for a token does not use up the start of the run', async (context) => {
  // Arrange
  const harness = createRunHarness({
    configuration: WITH_TOKEN,
    timings: { setupMs: 300 },
    askStoredValues: async () => {
      // Longer than the whole start may take.
      await new Promise((resolve) => setTimeout(resolve, 600))
      return new Map([['token', 'hunter2-token']])
    },
  })
  context.after(() => harness.run.stop())
  // Act
  await harness.run.prepare()
  // Assert
  assert.equal(harness.run.view().phase, 'ready')
})

test('Stop while the box is open ends the run without a value and without a browser', async () => {
  // Arrange
  const isAsked = defer<void>()
  const harness = createRunHarness({
    configuration: WITH_TOKEN,
    askStoredValues: async () => {
      isAsked.resolve()
      return new Promise(() => undefined)
    },
  })
  const prepared = harness.run.prepare().catch((failure: unknown) => failure)
  await isAsked.promise
  // Act
  await harness.run.stop()
  // Assert
  assert.ok((await prepared) instanceof StudyError)
  assert.equal(harness.log.includes('launch'), false)
})

test('a start with a value to type answers while the box is open, says so, and hides the value from then on', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  const typed = defer<string | undefined>()
  const questions: unknown[] = []
  service.environment.askLearnerSecret = async (question) => {
    questions.push(question)
    return typed.promise
  }
  let received: ReadonlyMap<string, string> | undefined
  service.environment.createChromeExtensionRun = async (input) => {
    const run = new FakeChromeExtensionRuntime()
    const prepare = run.prepare.bind(run)
    run.prepare = async (): Promise<void> => {
      received = await input.askStoredValues?.(['token'])
      await prepare()
    }
    return run
  }
  // Act
  const whileOpen = await service.startOnStoredBook({
    instanceId: service.instanceId,
    profile: 'chrome-extension',
    key: 'typed',
    configuration: {
      ...chromeExtensionConfigurationOf(harness),
      seed: { secrets: ['token'] },
    },
  })
  const record = service.record(whileOpen)
  typed.resolve('hunter2-token')
  await record.preparation
  // Assert
  assert.equal(
    'whileAsking' in whileOpen && whileOpen.whileAsking !== undefined,
    true,
  )
  assert.deepEqual(questions, [
    {
      runId: record.id,
      repository: harness.service.environment.workspace.split('/').at(-1),
      title: 'token',
      purpose: { storageKey: 'token' },
    },
  ])
  assert.deepEqual([...(received ?? [])], [['token', 'hunter2-token']])
  assert.deepEqual(
    service.maskLearnerSecretsInData({ said: 'It sent hunter2-token.' }),
    { said: 'It sent [masked].' },
  )
})

test('an explanation that quotes a typed value is saved without it', async (context) => {
  // Arrange
  const started = await startRecordedExtensionRun(context)
  const { service, record, run, studyId } = started
  recordTwoStops(run, record)
  await service.registerLearnerSecrets(['hunter2-token'])
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const content = extensionMaterial(await readExtensionEvents(service, studyId))
  // Act
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: {
      ...content,
      summary: 'The popup sends hunter2-token as its header.',
    },
  })
  // Assert
  const saved =
    await started.repository.extensionHistories.readLearningMaterial(studyId)
  assert.equal(
    saved?.content.summary,
    'The popup sends [masked] as its header.',
  )
})

// Value: protects=a saved explanation holds no password that the chat typed into a form of the extension and then repeats in a sentence, and keeps the name that a plain field shows; fails_when=the sentence is saved as it was written, or the plain text is hidden too; seam=the service with a recorded run that says which field took a secret; no_claim=a replay that is explained in a later session
test('an explanation that quotes a password that an action typed is saved without it', async (context) => {
  // Arrange
  const started = await startRecordedExtensionRun(context, {}, undefined, {
    clicks: [
      {
        title: 'Sign in',
        selector: '#ping',
        inputs: [
          { selector: '#user', text: 'annabel' },
          { selector: '#pw', text: 'river lantern' },
        ],
      },
    ],
  })
  const { service, record, run, studyId } = started
  const view = run.view.bind(run)
  run.view = () => ({ ...view(), inputStates: [['plain', 'secret']] })
  recordTwoStops(run, record)
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const content = extensionMaterial(await readExtensionEvents(service, studyId))

  // Act
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: {
      ...content,
      summary:
        'annabel signs in, and the worker stores river lantern as it is.',
    },
  })

  // Assert
  const saved =
    await started.repository.extensionHistories.readLearningMaterial(studyId)
  assert.equal(
    saved?.content.summary,
    'annabel signs in, and the worker stores [masked] as it is.',
  )
})

// Value: protects=an explanation whose steps cite stops, after an action typed the word `stop` into a password field; fails_when=the kind of the cited entry is hidden like a sentence, so the save is refused; no_claim=other words of Codebook
test('an explanation is saved when a password that an action typed spells the kind of the entry a step cites', async (context) => {
  // Arrange
  const started = await startRecordedExtensionRun(context, {}, undefined, {
    clicks: [
      {
        title: 'Sign in',
        selector: '#ping',
        inputs: [{ selector: '#pw', text: 'stop' }],
      },
    ],
  })
  const { service, record, run, studyId } = started
  const view = run.view.bind(run)
  run.view = () => ({ ...view(), inputStates: [['secret']] })
  recordTwoStops(run, record)
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const content = extensionMaterial(await readExtensionEvents(service, studyId))

  // Act
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: { ...content, summary: 'They typed stop.' },
  })

  // Assert
  const saved =
    await started.repository.extensionHistories.readLearningMaterial(studyId)
  assert.equal(saved?.content.summary, 'They typed [masked].')
  assert.deepEqual(
    saved?.content.steps.map(({ reference }) => reference?.type),
    ['stop', 'stop', 'result'],
  )
})

// Value: protects=a figure of an extension's replay shows no password that the chat typed and then repeats in it, also once the service has forgotten the run to make room for others; fails_when=the figures are hidden by other rules than the sentences, or a forgotten run takes along what its actions typed; no_claim=a replay that is explained after the editor was restarted
test('a figure that quotes a password that an action typed is saved without it, also after sixteen later runs', async (context) => {
  // Arrange
  const started = await startRecordedExtensionRun(context, {}, undefined, {
    clicks: [
      {
        title: 'Sign in',
        selector: '#ping',
        inputs: [{ selector: '#pw', text: 'river lantern' }],
      },
    ],
  })
  const { harness, service, record, run, studyId } = started
  const view = run.view.bind(run)
  run.view = () => ({ ...view(), inputStates: [['secret']] })
  recordTwoStops(run, record)
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const events = await readExtensionEvents(service, studyId)
  const [first, second] = events.filter(({ type }) => type === 'capture')
  assert.ok(first && second)
  service.environment.createChromeExtensionRun = async () =>
    new FakeChromeExtensionRuntime()
  const laterNames = Array.from({ length: 16 }, (_, index) => `later-${index}`)
  for (const key of laterNames) {
    const start = await service.startOnStoredBook({
      instanceId: service.instanceId,
      profile: 'chrome-extension',
      key,
      configuration: chromeExtensionConfigurationOf(harness),
    })
    await service.record(start).preparation
    await service.stop(start)
  }
  assert.equal(service.records.has(record.id), false)

  // Act
  const saved = await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: {
      ...extensionMaterial(events),
      summary: 'The worker stores river lantern.',
    },
    explainers: [
      {
        id: 'travels',
        kind: 'carry',
        title: 'How river lantern travels',
        point: 'It arrives as it was sent.',
        steps: [
          { stop: first.sequence, fact: 'type', label: 'Sent' },
          { stop: second.sequence, fact: 'pong', label: 'Answered' },
        ],
      },
    ],
  })

  // Assert
  const { extensionHistories } = started.repository
  const material = await extensionHistories.readLearningMaterial(studyId)
  const [figure] =
    (await extensionHistories.readFigures(studyId, saved.revision)) ?? []
  assert.equal(material?.content.summary, 'The worker stores [masked].')
  assert.equal(figure?.title, 'How [masked] travels')
})

// Value: protects=an explanation without a fault is saved whatever the learner typed; fails_when=a typed value that spells one of Codebook's own words for evidence hides that word, or one that stands in a participant's id makes it no id, and the save refuses the step; seam=the service with a recorded run; no_claim=a server's history, which goes the same way
test('an explanation is saved when typed values spell the word for what a step stands on and the id of a participant', async (context) => {
  // Arrange
  const started = await startRecordedExtensionRun(context)
  const { service, record, run, studyId } = started
  recordTwoStops(run, record)
  await service.registerLearnerSecrets(['observed', 'maple'])
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const content = extensionMaterial(await readExtensionEvents(service, studyId))
  // Act
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: {
      ...content,
      summary: 'What was observed at each stop.',
      participants: [
        ...content.participants,
        { id: 'maple-popup', label: 'The maple popup' },
        { id: 'hidden-1', label: 'Another one' },
      ],
      steps: content.steps.map((step) => ({ ...step, to: 'maple-popup' })),
    },
  })
  // Assert
  const saved =
    await started.repository.extensionHistories.readLearningMaterial(studyId)
  assert.equal(saved?.content.summary, 'What was [masked] at each stop.')
  assert.deepEqual(
    saved?.content.steps.map(({ evidence }) => evidence),
    content.steps.map(({ evidence }) => evidence),
  )
  // The id that holds the typed value is another one, the same wherever it stands, and none that the chat gave to something else.
  assert.deepEqual(saved?.content.participants.slice(-2), [
    { id: 'hidden-2', label: 'The [masked] popup' },
    { id: 'hidden-1', label: 'Another one' },
  ])
  assert.deepEqual(
    saved?.content.steps.map(({ to }) => to),
    content.steps.map(() => 'hidden-2'),
  )
})

// Value: protects=a learner who types slowly keeps the run: the box has a limit of its own; fails_when=the service ends the run at its whole-run deadline while the box stands there, and the typed value is lost; seam=the service's clock moved past the deadline; no_claim=the box's own limit
test('a run does not run out of time while the learner types a value', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  const typed = defer<string | undefined>()
  const isAsked = defer<void>()
  service.environment.askLearnerSecret = async () => {
    isAsked.resolve()
    return typed.promise
  }
  service.environment.createChromeExtensionRun = async (input) => {
    const run = new FakeChromeExtensionRuntime()
    const prepare = run.prepare.bind(run)
    run.prepare = async (): Promise<void> => {
      await input.askStoredValues?.(['token'])
      await prepare()
    }
    return run
  }
  const start = await service.startOnStoredBook({
    instanceId: service.instanceId,
    profile: 'chrome-extension',
    key: 'typed',
    configuration: {
      ...chromeExtensionConfigurationOf(harness),
      seed: { secrets: ['token'] },
    },
  })
  await isAsked.promise
  const record = service.record(start)
  record.deadlineAt = 0
  // Act
  service.maintain()
  const errorWhileAsked = record.error
  typed.resolve('hunter2-token')
  await record.preparation
  record.deadlineAt = 0
  service.maintain()
  // Assert
  assert.equal(errorWhileAsked, undefined)
  // Once the box is closed, the deadline holds again.
  assert.equal(
    record.error?.message,
    'Study wall deadline expired; history only.',
  )
})

test('a figure of an extension replay still shows a recorded value whose name is what the learner typed', async (context) => {
  // Arrange
  const started = await startRecordedExtensionRun(context)
  const { service, record, run, studyId } = started
  recordTwoStops(run, record)
  // The first stop recorded a local with this very name.
  await service.registerLearnerSecrets(['type'])
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const events = await readExtensionEvents(service, studyId)
  const [first, second] = events.filter(({ type }) => type === 'capture')
  assert.ok(first && second)
  // Act
  const saved = await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: extensionMaterial(events),
    explainers: [
      {
        id: 'travels',
        kind: 'carry',
        title: 'The type that travels',
        point: 'It arrives as it was sent.',
        steps: [
          { stop: first.sequence, fact: 'type', label: 'Sent' },
          { stop: second.sequence, fact: 'pong', label: 'Answered' },
        ],
      },
    ],
  })
  // Assert
  const [figure] =
    (await started.repository.extensionHistories.readFigures(
      studyId,
      saved.revision,
    )) ?? []
  assert.ok(figure?.kind === 'carry')
  assert.equal(figure.title, 'The [masked] that travels')
  assert.deepEqual(
    figure.steps.map(({ cell }) => 'text' in cell && cell.text),
    ['"ping"', '"ping"'],
  )
})

test('a console line loses a typed value before it is cut, so no part of one is left', () => {
  // Arrange
  const events: unknown[] = []
  const journal = new ExtensionOutputJournal(
    (_type, detail) => events.push(detail),
    { storage: [] },
    createKnownValueMask(() => new Set(['hunter2-token'])),
  )
  // Act
  journal.add('service-worker', `${'x'.repeat(3_990)} sent hunter2-token`)
  // Assert
  assert.equal(JSON.stringify(events).includes('hunter2'), false)
})

test('an observed value loses a typed value in its text and in its keys, and still tells that it changed', () => {
  // Arrange, Act
  const observed = buildExtensionObserved({
    kind: 'storage',
    key: 'lastLinks',
    before: { value: { 'hunter2-word': 1 } },
    after: { value: { 'hunter2-word': 2, last: 'by hunter2-word' } },
    observedAtMs: 10,
    roots: { storage: [] },
    maskKnown: createKnownValueMask(() => new Set(['hunter2-word'])),
  })
  // Assert
  assert.deepEqual(observed, {
    kind: 'storage',
    before: { value: { '[masked]': 1 } },
    after: { value: { '[masked]': 2, last: 'by [masked]' } },
    changed: true,
    observedAtMs: 10,
  })
})

test('a long typed token that the debugger cut in the middle leaves no readable piece', () => {
  // Arrange
  const token = 'a-made-up-token-that-the-learner-types-into-the-box-0214'
  const mask = createKnownValueMask(() => new Set([token]))
  // Act
  const shown = mask(
    `{workspace: 'acme', key: '${token.slice(0, 24)}…${token.slice(-24)}'}`,
  )
  // Assert
  assert.equal(shown, "{workspace: 'acme', key: '[masked]…[masked]'}")
})

test('a typed value of digits that the extension stores as a number is not shown', () => {
  // Arrange, Act
  const observed = buildExtensionObserved({
    kind: 'storage',
    key: 'account',
    before: { missing: true },
    after: { value: { id: 48_151_623, count: 2 } },
    observedAtMs: 10,
    roots: { storage: [] },
    maskKnown: createKnownValueMask(() => new Set(['48151623'])),
  })
  // Assert
  assert.deepEqual(observed.after, { value: { id: '[masked]', count: 2 } })
})

test('the time at the box counts neither against the limit of the run nor against that of the service', async (context) => {
  // Arrange
  const harness = createRunHarness({
    configuration: WITH_TOKEN,
    timings: { runMs: 700 },
    askStoredValues: async () => {
      await new Promise((resolve) => setTimeout(resolve, 900))
      return new Map([['token', 'hunter2-token']])
    },
  })
  context.after(() => harness.run.stop())
  // Act
  await harness.run.prepare()
  // Assert
  assert.equal(harness.run.view().phase, 'ready')
})

test('a value that was pasted with a space at its end is hidden without it too', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  service.environment.askLearnerSecret = async () => 'hunter2-token '
  service.environment.createChromeExtensionRun = async (input) => {
    const run = new FakeChromeExtensionRuntime()
    const prepare = run.prepare.bind(run)
    run.prepare = async (): Promise<void> => {
      await input.askStoredValues?.(['token'])
      await prepare()
    }
    return run
  }
  const start = await service.startOnStoredBook({
    instanceId: service.instanceId,
    profile: 'chrome-extension',
    key: 'typed',
    configuration: {
      ...chromeExtensionConfigurationOf(harness),
      seed: { secrets: ['token'] },
    },
  })
  // Act
  await service.record(start).preparation
  // Assert
  assert.equal(
    service.maskLearnerSecretsInData('Bearer hunter2-token'),
    'Bearer [masked]',
  )
})

test('each line of a value of several lines of the server’s settings is hidden', () => {
  // Arrange, Act
  const values = withEachLine(['owner-code: q7w8\nplan: two\nx'])
  // Assert
  assert.deepEqual(values, [
    'owner-code: q7w8\nplan: two\nx',
    'owner-code: q7w8',
    'plan: two',
  ])
})

test('the run says that it waits for the learner as long as the box stands there', async (context) => {
  // Arrange
  const phases: (true | undefined)[] = []
  const harness = createRunHarness({
    configuration: WITH_TOKEN,
    askStoredValues: async () => {
      phases.push(harness.run.view().asksForValue)
      return new Map([['token', 'hunter2-token']])
    },
  })
  context.after(() => harness.run.stop())
  // Act
  await harness.run.prepare()
  phases.push(harness.run.view().asksForValue)
  // Assert
  assert.deepEqual(phases, [true, undefined])
})

// Value: protects=the learner reads the numbers and names that the application holds, although the chat typed a short word as a password; fails_when=a short text is hidden inside other words and numbers, or stands readable as a word of its own; no_claim=a password of fewer than eight characters that the application joins to other letters
test('a short password is hidden where it stands alone, and changes no other word or number', () => {
  // Arrange
  const typed = ['1234', 'test']
  // Act
  const observed = buildExtensionObserved({
    kind: 'storage',
    key: 'state',
    before: { value: { count: 912345, latest: 'contest' } },
    after: {
      value: { count: 912345, pin: 1234, latest: 'contest', by: 'pw=test&n=1' },
    },
    observedAtMs: 10,
    roots: { storage: [] },
    maskKnown: createTypedSecretMask(() => typed),
  })
  // Assert
  assert.deepEqual(observed.before, {
    value: { count: 912345, latest: 'contest' },
  })
  assert.deepEqual(observed.after, {
    value: {
      count: 912345,
      pin: '[masked]',
      latest: 'contest',
      by: 'pw=[masked]&n=1',
    },
  })
})

// Value: protects=a password of eight characters or more is read nowhere, also where the application joined it to other letters or wrote it into an address; fails_when=a long text is taken as a word of its own, or a sign of it is read as a pattern
test('a longer password is hidden inside other text and in an address too', () => {
  // Arrange
  const mask = createTypedSecretMask(() => ['river(+)lantern', 'a.b?', 'c-d/e'])
  // Act
  const shown = mask(
    'anriver(+)lanterns /in?p=river(%2B)lantern a.b? axb? c-d/e',
  )
  // Assert
  assert.equal(shown, 'an[masked]s /in?p=[masked] [masked] axb? [masked]')
})
