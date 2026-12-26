import type { LoadedModuleName } from './moduleLoadedInOtherCase'

/**
 * Names the evidence files of one seal of a stop, so each journal entry names the bytes of its own files.
 *
 * Called by {@link ConfiguredBrowserRun} for the first seal of a stop and for each renewal.
 * @param index - The stop's place among the declared stops.
 * @param generation - The page generation of a renewal; `undefined` for the first seal.
 * @param loadedAs - The name the page loaded the file under, for a seal of that module.
 * @returns The name the three files share.
 * @example sealedFileStemOf(0, 1) // => 'sealed-0-generation-1'
 */
export function sealedFileStemOf(
  index: number,
  generation: number | undefined,
  loadedAs: LoadedModuleName | undefined,
): string {
  if (generation === undefined) return `sealed-${index}`
  return `sealed-${index}-generation-${generation}${loadedAs ? '-as-loaded' : ''}`
}
