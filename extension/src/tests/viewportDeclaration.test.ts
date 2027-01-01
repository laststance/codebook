import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { parseChromeExtensionConfiguration } from '../utils/parseChromeExtensionConfiguration'

import { baselineConfiguration } from './utils/chromeExtensionFixture'
import { configuredServiceHarness } from './utils/configuredServiceHarness'

/** A complete configuration of one click in an app of a made-up project. */
const ONE_CLICK = {
  version: 3,
  adapter: 'vite-dev',
  book: { bookId: 'orders', revision: 1, nodeId: 'charts', anchorIndex: 0 },
  source: { path: 'src/charts.ts', hash: 'a'.repeat(64), line: 6, column: 5 },
  participant: 'browser',
  afterOperation: 1,
  before: [{ kind: 'visible', selector: '#menu' }],
  after: [{ kind: 'visible', selector: '#chart' }],
  operations: [{ kind: 'click', title: 'Charts', selector: '#charts' }],
  inspections: [{ path: 'name', mode: 'value', required: true }],
}

/** Answers `accepted`, or where a configuration is refused and why. */
function judged(configuration: object): string {
  const { success, error } = liveRepositoryConfigSchema.safeParse(configuration)
  return success ? 'accepted' : JSON.stringify(error.issues)
}

// Value: protects=a question about the phone's or a wide layout in any kind of application; fails_when=an adapter takes no size, or the limits themselves are refused
test('a page of every adapter takes a declared size, up to its limits', () => {
  // Act
  const answers = [
    'next-dev-webpack',
    'vite-dev',
    'react-scripts-dev',
    'expo-web-dev',
    'static-page',
    'laravel-dev',
  ].flatMap((adapter) =>
    [
      { width: 320, height: 480 },
      { width: 1920, height: 1200 },
    ].map((viewport) => judged({ ...ONE_CLICK, adapter, viewport })),
  )
  // Assert
  assert.deepEqual(new Set(answers), new Set(['accepted']))
})

for (const { says, viewport, reason } of [
  {
    says: 'narrower than a phone',
    viewport: { width: 319, height: 800 },
    reason: 'expected a whole number of CSS pixels from 320 to 1920.',
  },
  {
    says: 'higher than its limit',
    viewport: { width: 1280, height: 1201 },
    reason: 'expected a whole number of CSS pixels from 480 to 1200.',
  },
  {
    says: 'of half a pixel',
    viewport: { width: 390.5, height: 844 },
    reason: 'expected a whole number of CSS pixels from 320 to 1920.',
  },
  {
    says: 'written as text',
    viewport: { width: '390', height: 844 },
    reason: 'expected a whole number of CSS pixels from 320 to 1920.',
  },
  {
    says: 'with a device beside it',
    viewport: { width: 390, height: 844, mobile: true },
    reason: 'mobile',
  },
  { says: 'without a height', viewport: { width: 390 }, reason: 'height' },
]) {
  // Value: protects=a chat that declares a size Codebook does not take reads what it takes; fails_when=the size is rounded, cut to a limit or ignored
  test(`a size ${says} is refused and the refusal says what is expected`, () => {
    // Act
    const answer = judged({ ...ONE_CLICK, viewport })
    // Assert
    assert.ok(answer.includes(reason), answer)
  })
}

// Value: protects=a popup is shown as large as it really is; fails_when=a popup's run accepts a size and ignores it, or the refusal leaves the chat without a way on; no_claim=the size of the page itself (ownedExtensionBrowser.test.ts)
test("an extension's page and a content script's page take a size, and a popup refuses one and says why", () => {
  // Arrange
  const viewport = { width: 390, height: 844 }
  const sizeOf = (surface: object): unknown =>
    parseChromeExtensionConfiguration(
      baselineConfiguration({
        surface,
        viewport,
        stops: [{ path: 'popup/popup.js', line: 2, context: 'page' }],
      }),
    ).viewport
  // Act
  const ofPage = sizeOf({ kind: 'page', path: 'options.html' })
  // Assert
  assert.deepEqual(ofPage, viewport)
  assert.throws(
    () => sizeOf({ kind: 'popup' }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      error.message.includes(
        'a popup is as large as its own content makes it, so it takes no viewport',
      ),
  )
})

// Value: protects=an answer about the phone layout is never given from the run of the wide one; fails_when=a start that is repeated with another size finds the run of the first
test('the same key with another page size is another start and is refused', async (context) => {
  // Arrange
  const { service, configuration } = await configuredServiceHarness(context)
  const start = (viewport?: { width: number; height: number }) =>
    service.start({
      instanceId: service.instanceId,
      profile: 'repository-browser',
      key: 'charts',
      configuration: {
        version: 3,
        adapter: configuration.adapter,
        book: configuration.book,
        source: configuration.source,
        participant: 'browser',
        afterOperation: 1,
        before: configuration.action.before,
        after: configuration.action.after,
        operations: [{ kind: 'click', title: 'Charts', selector: '#submit' }],
        inspections: configuration.inspections,
        ...(viewport && { viewport }),
      },
    })
  const first = start({ width: 390, height: 844 })
  // Act
  const repeated = start({ width: 390, height: 844 })
  // Assert
  assert.equal(repeated.runId, first.runId)
  for (const viewport of [{ width: 1280, height: 800 }, undefined])
    assert.throws(
      () => start(viewport),
      (error: unknown) =>
        error instanceof StudyError && error.code === 'IDEMPOTENCY_CONFLICT',
    )
})
