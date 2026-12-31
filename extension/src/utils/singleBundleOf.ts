import type { BundleSource } from '../repositoryBundle'

/** The error {@link singleBundleOf} throws for differing copies; callers match on this class, not on the message. */
export class AmbiguousBundleError extends Error {
  constructor() {
    super(
      'Two of the scripts that Next built for this page hold the file of the stop in different versions, so nothing proves which of them the page runs. Start the run once more, which has Next build them anew; when that says the same, put the stop in another file of the page.',
    )
    this.name = 'AmbiguousBundleError'
  }
}

/**
 * Reduces the copies of one stop's module that several chunks carry to the one module they are.
 *
 * Why it exists: a module that two chunks both carry with identical bytes is one module (the page and `_app`, or a layout and the page, may share an import): the page runs whichever it loads first. Differing bytes cannot be told apart and must not be sealed. Called by {@link readDevelopmentBundle} and {@link readPagesDevelopmentBundle} for the browser chunks, by {@link readPagesServerBundle} for the server chunks a compile requires, and by the seals of a workspace library.
 * @param bundles - The module as each chunk that carries it gave it.
 * @returns The first copy, or `undefined` when no chunk carries the module.
 * @throws {@link AmbiguousBundleError} when two copies differ in their code or their map.
 * @example
 * singleBundleOf([bundle, bundle]) // => bundle
 * singleBundleOf([]) // => undefined
 */
export function singleBundleOf(
  bundles: readonly BundleSource[],
): BundleSource | undefined {
  const [first] = bundles
  if (
    first &&
    bundles.some(
      (bundle) =>
        bundle.javascript !== first.javascript ||
        bundle.sourceMap !== first.sourceMap,
    )
  )
    throw new AmbiguousBundleError()
  return first
}
