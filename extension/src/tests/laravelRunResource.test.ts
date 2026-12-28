import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { readResource } from '../resources'
import type { ConfiguredRuntimeView, LaravelRunView } from '../runtime'
import { explainSchema } from '../schemas'
import { resolveCapturedFactPaths } from '../utils/resolveCapturedFactPaths'
import { applicationFieldsOf } from '../utils/runResourceFields'

import { configuredServiceHarness } from './utils/configuredServiceHarness'
import { ControlledOperationsRuntime } from './utils/controlledOperationsRuntime'
import { LARAVEL_CONTROLLER, laravelStudy } from './utils/laravelStudy'
import { startPausedEntryRun } from './utils/pausedEntryRun'

/** Starts a browser run whose view says what the Laravel application of a run would, since no start accepts the adapter yet. */
async function runShowing(context: TestContext, laravel: LaravelRunView) {
  const harness = await configuredServiceHarness(
    context,
    undefined,
    (directory, definition) =>
      new ControlledOperationsRuntime(directory, definition),
  )
  const { service, configuration } = harness
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: 'repository-browser',
    key: 'start',
    configuration: {
      version: 3,
      adapter: configuration.adapter,
      book: configuration.book,
      source: configuration.source,
      participant: 'browser',
      entryPath: '/orders/create',
      afterOperation: 1,
      before: configuration.action.before,
      after: configuration.action.after,
      operations: [{ kind: 'click', title: 'Save', selector: '#save' }],
      inspections: configuration.inspections,
    },
  })
  const record = service.record(receipt)
  await record.preparation
  const runtime = harness.runtimes[0]!
  const view = runtime.view()
  context.mock.method(runtime, 'view', () => ({ ...view, laravel }))
  return service.state(record)
}

// Value: protects=the learner is asked once, by the editor: the chat reads that the question about starting the application stands open and waits for the answer; fails_when=the run resource keeps the state of the application to itself, so the chat asks a second time or takes the run for a stuck one; no_claim=the dialog itself
test('a run on a Laravel page says that the editor asks while the learner decides about the start', async (context) => {
  // Act
  const asking = await runShowing(context, {
    state: 'confirming',
    laravelVersion: '13.41.0',
    phpVersion: '8.5.13',
    xdebugVersion: '3.5.3',
  })
  const starting = await runShowing(context, { state: 'starting' })
  // Assert
  assert.equal(
    asking.whileAsking,
    'The editor asks the learner now. Tell them so once, in one sentence, then read runUri again with waitSeconds: 45: it answers when they have decided. Do not ask them in the chat.',
  )
  assert.deepEqual('laravel' in asking && asking.laravel, {
    state: 'confirming',
    laravelVersion: '13.41.0',
    phpVersion: '8.5.13',
    xdebugVersion: '3.5.3',
  })
  assert.equal('whileAsking' in starting, false)
})

// Value: protects=the run resource of every other page stays as it is; fails_when=a Vite or Next run gains an empty laravel block; no_claim=the block's fields
test('a run without a Laravel application names none', () => {
  // Arrange
  const view = { applicationOrigin: 'http://localhost:5173' }
  // Act
  const fields = applicationFieldsOf(view as ConfiguredRuntimeView, false)
  // Assert
  assert.equal(fields.applicationOrigin, 'http://localhost:5173')
  assert.equal('laravel' in fields, false)
})

// Value: protects=a chat that explains a pause in PHP by the names it read there keeps its explanation in the first try, as at a pause of the page; fails_when=a PHP path without the word value: is refused, or one whose array key holds a colon finds no fact; no_claim=which values a stop captured
test('an explanation may cite a PHP value by its path alone', () => {
  // Arrange
  const captured = { "value:$data['title']": "'Tea'", "value:$row['a:b']": '2' }
  const cite = (valuePaths: string[]) => ({
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    key: 'explain',
    snapshotUri: 'codebook://run/snapshots/php-session%3A1',
    sourceHash: 'a'.repeat(64),
    valuePaths,
    interpretation: 'The title arrived.',
  })
  const paths = ["$data['title']", "$row['a:b']"]
  // Act
  const answer = explainSchema.safeParse(cite(paths))
  const resolved = resolveCapturedFactPaths(paths, captured)
  // Assert
  assert.equal(answer.error?.message, undefined)
  assert.deepEqual(resolved.paths, [
    "value:$data['title']",
    "value:$row['a:b']",
  ])
})

// Value: protects=the chat reads the PHP file a pause stood in, as it was, and is told that there is no JavaScript to look for; fails_when=the source of a pause in PHP is refused because no module was sealed for it, is called TypeScript, or its script address answers with an empty text; no_claim=how the run keeps the text
test('the source of a pause in PHP is the PHP file itself, with no JavaScript and no map', async (context) => {
  // Arrange
  const { service, record, snapshot } = await startPausedEntryRun(context)
  snapshot.source = laravelStudy().observations[1]!.source
  const source = `${service.uri(record.id, `snapshots/${encodeURIComponent(snapshot.id)}`)}/source`
  // Act
  const php = await readResource(service, `${source}/typescript`)
  const others = await Promise.all(
    ['javascript', 'map'].map((kind) =>
      readResource(service, `${source}/${kind}`).then(
        () => 'answered',
        (error: unknown) => error instanceof StudyError && error.message,
      ),
    ),
  )
  // Assert
  assert.deepEqual('text' in php && [php.mimeType, php.text], [
    'text/x-php',
    LARAVEL_CONTROLLER.text,
  ])
  assert.deepEqual(others, [
    'PHP ran the cited file itself: this pause has no JavaScript and no source map.',
    'PHP ran the cited file itself: this pause has no JavaScript and no source map.',
  ])
})
