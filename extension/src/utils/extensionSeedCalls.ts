import type { ChromeExtensionConfiguration } from '../chromeExtensionConfigSchemas'
import type {
  ExtensionSeedBookmark,
  ExtensionSeedCall,
} from '../chromeExtensionContracts'

/** What stands in a seed call's arguments for the answer of an earlier call. */
type SeedAnswerReference = { $call: number; field?: string }

/**
 * Tells whether a value in a seed call's arguments stands for the answer of an earlier call; read by {@link shiftReferences} and by the configuration's check ({@link addExtensionSeedIssues}).
 * @param value - Any value inside the arguments.
 * @returns `true` for an object with a numeric `$call`.
 * @example isSeedAnswerReference({ $call: 1, field: 'id' }) // => true
 */
export function isSeedAnswerReference(
  value: unknown,
): value is SeedAnswerReference {
  return (
    typeof value === 'object' &&
    value !== null &&
    '$call' in value &&
    typeof value.$call === 'number'
  )
}

/** Copies a value with every `$call` number raised by `offset`, because the declared calls follow the calls of the bookmarks and the storage. */
function shiftReferences(value: unknown, offset: number): unknown {
  if (Array.isArray(value))
    return value.map((entry) => shiftReferences(entry, offset))
  if (typeof value !== 'object' || value === null) return value
  if (isSeedAnswerReference(value))
    return { ...value, $call: value.$call + offset }
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => [
      name,
      shiftReferences(entry, offset),
    ]),
  )
}

/** Appends one `chrome.bookmarks.create` per node, a folder before its children, each child naming its folder by the answer of the folder's call. */
function addBookmarkCalls(
  calls: ExtensionSeedCall[],
  bookmarks: readonly ExtensionSeedBookmark[],
  parentCall: number | undefined,
): void {
  for (const { title, url, children } of bookmarks) {
    calls.push({
      method: 'chrome.bookmarks.create',
      arguments: [
        {
          title,
          ...(url === undefined ? {} : { url }),
          // A top-level node names no parent: Chrome then uses "Other bookmarks".
          ...(parentCall === undefined
            ? {}
            : { parentId: { $call: parentCall, field: 'id' } }),
        },
      ],
      from: 'seed.bookmarks',
    })
    addBookmarkCalls(calls, children ?? [], calls.length)
  }
}

/**
 * Lists every call a declared seed stands for, in the order they are made: one per bookmark node, one that sets the storage, then the declared calls.
 * Why: whatever state an extension reads (tabs, history, synced storage, alarms), the `chrome.*` API that holds it can write it, so bookmarks and storage are two uses of the same calls.
 * Called by {@link resolveChromeExtensionRun}; the launch makes the calls ({@link seedExtension}).
 * @param seed - The declaration's `seed`.
 * @returns The calls; empty for an empty seed.
 * @example
 * extensionSeedCalls({ storage: { theme: 'dark' } })
 * // => [{ method: 'chrome.storage.local.set', arguments: [{ theme: 'dark' }], from: 'seed.storage' }]
 */
export function extensionSeedCalls(
  seed: ChromeExtensionConfiguration['seed'],
): ExtensionSeedCall[] {
  const calls: ExtensionSeedCall[] = []
  addBookmarkCalls(calls, seed.bookmarks ?? [], undefined)
  if (seed.storage !== undefined && Object.keys(seed.storage).length > 0)
    calls.push({
      method: 'chrome.storage.local.set',
      arguments: [seed.storage],
      from: 'seed.storage',
    })
  const offset = calls.length
  seed.calls?.forEach((call, index) =>
    calls.push({
      method: call.method,
      arguments: call.arguments.map((argument) =>
        shiftReferences(argument, offset),
      ),
      from: `seed.calls[${index}]`,
    }),
  )
  return calls
}
