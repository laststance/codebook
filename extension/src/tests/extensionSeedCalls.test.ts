import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import { runSeedCalls } from '../runtimeSupport/utils/runSeedCalls'
import { extensionSeedCalls } from '../utils/extensionSeedCalls'

/** A declaration with the given seed; only the seed matters here. */
function declarationWith(seed: unknown): unknown {
  return {
    version: 1,
    adapter: 'chrome-mv3-unpacked',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    extensionRoot: 'ext',
    surface: { kind: 'popup' },
    clicks: [{ title: 'Open', selector: '#open' }],
    stops: [{ path: 'popup.js', line: 1, context: 'page' }],
    observe: { kind: 'popup' },
    seed,
  }
}

// protects=a declared call that takes an earlier call's answer still takes that one's after the bookmarks and the storage were put before it; fails_when=the numbers are not shifted, so a tab id is read from a bookmark; no_claim=Chrome making the calls
test('declared calls keep pointing at each other when bookmarks and storage come before them', () => {
  // Arrange
  const seed = {
    bookmarks: [{ title: 'Reading' }],
    storage: { theme: 'dark' },
    calls: [
      { method: 'chrome.tabs.create', arguments: [{ url: 'about:blank' }] },
      {
        method: 'chrome.tabs.group',
        arguments: [{ tabIds: [{ $call: 1, field: 'id' }] }],
      },
    ],
  }
  // Act
  const calls = extensionSeedCalls(seed)
  // Assert
  assert.deepEqual(calls, [
    {
      method: 'chrome.bookmarks.create',
      arguments: [{ title: 'Reading' }],
      from: 'seed.bookmarks',
    },
    {
      method: 'chrome.storage.local.set',
      arguments: [{ theme: 'dark' }],
      from: 'seed.storage',
    },
    {
      method: 'chrome.tabs.create',
      arguments: [{ url: 'about:blank' }],
      from: 'seed.calls[0]',
    },
    {
      method: 'chrome.tabs.group',
      arguments: [{ tabIds: [{ $call: 3, field: 'id' }] }],
      from: 'seed.calls[1]',
    },
  ])
})

// protects=configurations written before seed.calls still parse and mean the same state; fails_when=calls becomes required or bookmarks and storage are refused; no_claim=Chrome
test('a seed of bookmarks and storage alone is still accepted', () => {
  // Arrange
  const declaration = declarationWith({
    bookmarks: [
      {
        title: 'Reading',
        children: [{ title: 'Docs', url: 'https://docs.example/' }],
      },
    ],
    storage: { theme: 'dark' },
  })
  // Act
  const parsed = chromeExtensionConfigSchema.parse(declaration)
  // Assert
  assert.deepEqual(
    extensionSeedCalls(parsed.seed).map(({ method }) => method),
    [
      'chrome.bookmarks.create',
      'chrome.bookmarks.create',
      'chrome.storage.local.set',
    ],
  )
})

for (const { name, seed, issue } of [
  {
    name: 'a function outside chrome',
    seed: { calls: [{ method: 'document.write', arguments: ['x'] }] },
    issue: 'expected a chrome.* function such as chrome.tabs.create',
  },
  {
    name: 'the answer of a call that has not been made yet',
    seed: {
      calls: [
        {
          method: 'chrome.tabs.remove',
          arguments: [{ $call: 1, field: 'id' }],
        },
      ],
    },
    issue: '$call',
  },
  {
    name: 'more calls than the limit',
    seed: {
      calls: Array.from({ length: 201 }, () => ({
        method: 'chrome.tabs.create',
      })),
    },
    issue: '200',
  },
]) {
  // protects=a seed that cannot work is refused before Chrome starts; fails_when=it is accepted and fails inside the page; no_claim=which chrome functions exist
  test(`a seed that names ${name} is refused`, () => {
    // Act
    const parsed = chromeExtensionConfigSchema.safeParse(declarationWith(seed))
    // Assert
    assert.equal(parsed.success, false)
    assert.ok(
      parsed.error?.issues.some(({ message }) => message.includes(issue)),
      JSON.stringify(parsed.error?.issues),
    )
  })
}

// protects=prepared data that is made of calls which need each other's answers, such as a tab put into a group, and a chat that has to learn which call Chrome refused and why; fails_when=an answer does not reach the later call at its depth, a call loses the API it belongs to, or a failed one is passed over; no_claim=Chrome's own answers
test('the calls of a seed run in order in the page, and the first one that fails is named with the words of Chrome', async (context) => {
  // Arrange: an API whose functions need their own object, as those of Chrome do.
  const groups: unknown[] = []
  const tabs = {
    lastId: 6,
    async create() {
      this.lastId += 1
      return { id: this.lastId, window: { id: 3 } }
    },
    async group(options: unknown): Promise<void> {
      groups.push(options)
    },
    async remove(): Promise<void> {
      throw new Error('No tab with id: 99.')
    },
  }
  Object.assign(globalThis, { chrome: { tabs } })
  context.after(() => Reflect.deleteProperty(globalThis, 'chrome'))
  const twoTabs = [
    { method: 'chrome.tabs.create', arguments: [{ url: 'about:blank' }] },
    { method: 'chrome.tabs.create', arguments: [] },
  ]
  const tabOf = (call: number) => ({ $call: call, field: 'id' })
  // Act
  const grouped = await runSeedCalls([
    ...twoTabs,
    {
      method: 'chrome.tabs.group',
      arguments: [
        {
          tabIds: [tabOf(1), tabOf(2)],
          createProperties: { windowId: { $call: 2, field: 'window.id' } },
        },
      ],
    },
  ])
  const refused = await runSeedCalls([
    ...twoTabs,
    { method: 'chrome.tabs.remove', arguments: [99] },
  ])
  const notPermitted = await runSeedCalls([
    { method: 'chrome.bookmarks.create', arguments: [{ title: 'Reading' }] },
  ])
  // Assert
  assert.deepEqual(grouped, { done: true })
  assert.deepEqual(groups, [
    { tabIds: [7, 8], createProperties: { windowId: 3 } },
  ])
  assert.deepEqual(refused, {
    done: false,
    index: 2,
    reason: 'No tab with id: 99.',
  })
  assert.deepEqual(notPermitted, { done: false, index: 0 })
})
