import type { ExtensionSeedCall } from '../../chromeExtensionContracts'

/** What the page answers after the seed calls: every call settled, or the first one that did not and Chrome's words for it (none when the page has no such API). */
export type SeedCallsAnswer =
  { done: true } | { done: false; index: number; reason?: string }

/**
 * Makes the calls of a seed one after another inside the extension's own page; serialized with `toString()`, so everything it uses is declared inside it.
 * Sent by {@link seedExtension}; exported so a test runs it against a made-up `chrome`.
 * @param calls - The calls in order.
 * @returns `done: true` once every call settled; otherwise the 0-based index of the call that failed, with Chrome's words, or without `reason` when the page's `chrome` holds no such function (the manifest does not permit the API).
 * @example await runSeedCalls([{ method: 'chrome.tabs.create', arguments: [{ url: 'about:blank' }] }]) // => { done: true }
 */
export async function runSeedCalls(
  calls: readonly Pick<ExtensionSeedCall, 'method' | 'arguments'>[],
): Promise<SeedCallsAnswer> {
  const answers: unknown[] = []
  const memberOf = (owner: unknown, name: string): unknown =>
    typeof owner === 'object' && owner !== null
      ? Reflect.get(owner, name)
      : undefined
  /** Puts the answers of earlier calls where the arguments name them. */
  const withAnswers = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(withAnswers)
    if (typeof value !== 'object' || value === null) return value
    const callNumber = memberOf(value, '$call')
    if (typeof callNumber === 'number') {
      const field = memberOf(value, 'field')
      const names = typeof field === 'string' ? field.split('.') : []
      return names.reduce(memberOf, answers[callNumber - 1])
    }
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, withAnswers(entry)]),
    )
  }
  for (const [index, call] of calls.entries()) {
    const names = call.method.split('.')
    const owner = names.slice(0, -1).reduce(memberOf, globalThis)
    const method = memberOf(owner, names.at(-1) ?? '')
    if (typeof method !== 'function') return { done: false, index }
    try {
      answers.push(
        await Reflect.apply(method, owner, call.arguments.map(withAnswers)),
      )
    } catch (error) {
      return {
        done: false,
        index,
        reason: error instanceof Error ? error.message : String(error),
      }
    }
  }
  return { done: true }
}
