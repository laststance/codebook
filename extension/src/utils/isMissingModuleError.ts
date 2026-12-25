/** The codes of an error about a module that is not there: Node's for an import and for a `require`, and Vite's for a package without the entry its manifest names. */
const MISSING_MODULE_CODES: readonly unknown[] = [
  'ERR_MODULE_NOT_FOUND',
  'MODULE_NOT_FOUND',
  'ERR_RESOLVE_PACKAGE_ENTRY_FAIL',
]

/** Reads one field of an unknown value. @example fieldOf(new Error('x'), 'code') // => undefined */
function fieldOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? Reflect.get(value, name)
    : undefined
}

/**
 * Tells whether a Vite config could not be loaded because a module is missing.
 *
 * Why it exists: before a config resolves, the folder of its env files is unknown, so anything an error holds (its text, a path, a name) may hold a value of them (owner decision D7). This one bit is all that is taken from the error; what the learner hears comes from the repository's manifests ({@link missingDependencySentenceOf}). Called by the Vite launcher (`viteLauncher.ts`) for a config that failed before it resolved.
 * @param error - What ended the load; a bundler's error holds the first one of its own under `errors`.
 * @returns `true` for an error with one of the {@link MISSING_MODULE_CODES}, itself or as the bundler's plugin error.
 * @example
 * isMissingModuleError(Object.assign(new Error('…'), { code: 'MODULE_NOT_FOUND' })) // => true
 * isMissingModuleError(new Error('Cannot find module')) // => false
 */
export function isMissingModuleError(error: unknown): boolean {
  const errors = fieldOf(error, 'errors')
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined
  return [
    fieldOf(error, 'code'),
    // rolldown (Vite 8), then esbuild (Vite 6 and 7).
    fieldOf(first, 'pluginCode'),
    fieldOf(fieldOf(first, 'detail'), 'code'),
  ].some((code) => MISSING_MODULE_CODES.includes(code))
}
