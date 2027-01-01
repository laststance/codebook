// What a chat and a learner read about the size of a run's page, before the first selector is written and after a refusal.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { VIEWPORT_API } from '../constants'
import { adapterPageAddressOf, BROWSER_ADAPTER_PAGES } from '../helpStartPages'
import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { readResource } from '../resources'
import { hiddenControlHint } from '../utils/hiddenControlHint'

import { createHarness } from './helpers'
import { readBundledSkillFile, unwrapped } from './utils/readBundledSkillFile'

/** What a chat reads whole and at once. */
const ANSWER_LIMIT_BYTES = 8_192

/** A complete configuration of one click in an app of a made-up project, without a size. */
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

// Value: protects=a chat knows for which layout it writes its first selector, whatever kind of app it runs; fails_when=the start page of a browser adapter or of an extension leaves the size out, or no longer fits one answer; no_claim=that a chat follows it
test('the start page of every run with a page says how large the page is and how another size is declared', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const addresses = [
    'codebook://help/repository-browser',
    ...Object.values(BROWSER_ADAPTER_PAGES).map(adapterPageAddressOf),
    'codebook://help/chrome-extension',
  ]
  for (const address of addresses) {
    // Act
    const page = await readResource(harness.service, address)
    const text = 'text' in page ? page.text : ''
    // Assert
    assert.match(
      text,
      /[Pp]age (?:\(not a popup\) )?is 1280 × 800 px, or as viewport: \{ width, height \} declares\./,
      address,
    )
    assert.ok(Buffer.byteLength(text) <= ANSWER_LIMIT_BYTES, address)
  }
})

// Value: protects=a chat that is asked about a phone finds a size it can copy, the limits, and what a refusal of a hidden control asks of it; fails_when=the section is cut, its example is refused by a start, or the sentence it explains is worded otherwise in the refusal; no_claim=that the example's size is the learner's
test('the help on the page size gives a size that a start accepts, its limits and what a hidden control means', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  // Act
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/pageSize',
  )
  const text = 'text' in resource ? resource.text : '{}'
  const section = JSON.parse(text).pageSize
  const started = liveRepositoryConfigSchema.safeParse({
    ...ONE_CLICK,
    ...section.example,
  })
  // Assert
  assert.ok(Buffer.byteLength(text) <= ANSWER_LIMIT_BYTES)
  assert.equal(section.minimumApi, VIEWPORT_API)
  assert.deepEqual(section.example, { viewport: { width: 390, height: 844 } })
  assert.equal(started.error?.message, undefined)
  assert.ok(
    section.summary.includes(
      'whole numbers, width 320 to 1920, height 480 to 1080',
    ),
    section.summary,
  )
  const quoted = "The control exists but is not visible at the run's page size"
  assert.ok(section.hiddenControl.includes(`"${quoted}"`))
  assert.ok(hiddenControlHint({ width: 390, height: 844 }).includes(quoted))
})

// Value: protects=a question about a Laravel page or an extension finds the same way to another size, and an extension's chat knows that a wider page can show a secret; fails_when=one of the two helps leaves it out; no_claim=the wording around it
test('the help for Laravel and the help for extensions say how another page size is declared', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const readText = async (address: string): Promise<string> => {
    const page = await readResource(harness.service, address)
    return 'text' in page ? page.text : ''
  }
  // Act
  const laravel = await readText('codebook://help/laravel-dev/operations')
  const extension = await readText('codebook://help/chrome-extension/limits')
  // Assert
  assert.ok(laravel.includes('codebook://help/repository-browser/pageSize'))
  assert.ok(
    extension.includes(
      'A popup refuses it, because a popup is as large as its own content makes it.',
    ),
  )
  assert.ok(
    extension.includes(
      'they show what the page shows, a secret in plain text too',
    ),
  )
})

// Value: protects=a learner who reads a refusal, or who wants another layout, finds both in the README, with the limits and the formats a run really has; fails_when=the README names other limits, another sentence or another format than the build; no_claim=the rest of the two entries
test('the README tells the size of the page, its limits, the refusal of a hidden control and the formats', async () => {
  // Arrange
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )
  const entryOf = (title: string): string =>
    readme.split('\n').find((line) => line.startsWith(`- **${title}`)) ?? ''
  // Act
  const ofRepository = entryOf(
    `The size of the page (MCP API ${VIEWPORT_API}).**`,
  )
  const ofExtension = entryOf(
    `The size of an extension's page (MCP API ${VIEWPORT_API}).**`,
  )
  // Assert
  for (const told of [
    '1280 × 800 pixels',
    'whole numbers from 320 to 1920 and from 480 to 1080',
    '`defaultViewport`',
    hiddenControlHint({ width: 1280, height: 800 }).trim(),
    '`.study.v36.json`',
  ])
    assert.ok(ofRepository.includes(told), told)
  for (const told of [
    '1280 × 800 pixels',
    '320 to 1920 by 480 to 1080',
    'refused before Chrome starts',
    'a secret in plain text too',
    'history format 8',
  ])
    assert.ok(ofExtension.includes(told), told)
})

// Value: protects=the bundled skill, which a chat reads before any help, sends it to the size of the page; fails_when=the skill leaves out where the size stands or how another is declared; no_claim=that a chat follows it
test('the bundled skill names where the size of the page stands and how a run takes another', async () => {
  // Arrange, Act
  const browserRuns = unwrapped(
    await readBundledSkillFile('references/browser-and-server-runs.md'),
  )
  const extensionRuns = unwrapped(
    await readBundledSkillFile('references/test-extension-script-runs.md'),
  )
  // Assert
  assert.ok(
    browserRuns.includes('`defaultViewport` in `codebook_status`'),
    'where the size stands',
  )
  assert.ok(
    browserRuns.includes('codebook://help/repository-browser/pageSize'),
    'where the section stands',
  )
  assert.ok(
    extensionRuns.includes(
      `\`viewport\` declares another page size (API ${VIEWPORT_API}); a popup takes none.`,
    ),
    'what an extension run takes',
  )
})
