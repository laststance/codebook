import { REPOSITORY_JAVASCRIPT_LIMIT_BYTES } from '../constants'

import { isNextClientReferenceStub } from './isNextClientReferenceStub'
import { sameScriptUrl } from './sameScriptUrl'

/** What the text of a client reference module calls: React's registration since Next 15, Next's own proxy before. */
const CLIENT_REFERENCE_CALL = /registerClientReference|createProxy/
/** What webpack writes after each module of a chunk. */
const MODULE_END = '\n/***/ })'

/**
 * Says whether a chunk defines a client reference as plain code, without an evaluated module; called by {@link findNextClientReferenceStub}.
 *
 * Why it exists: before Next 15.5 the stub has no original and no source map, so webpack writes it into the chunk as an ordinary function under the module's key.
 * @param chunk - The chunk's text.
 * @param rscScriptUrl - The `webpack-internal:///(rsc)/./<path>` address of the stop's file.
 * @returns `true` when the module under that key calls {@link CLIENT_REFERENCE_CALL}.
 * @example definesPlainClientReference(chunkOfNext14, 'webpack-internal:///(rsc)/./components/save-button.tsx') // => true for a `'use client'` file
 */
function definesPlainClientReference(
  chunk: string,
  rscScriptUrl: string,
): boolean {
  const key = `${JSON.stringify(rscScriptUrl.replace('webpack-internal:///', ''))}:`
  const start = chunk.indexOf(key)
  if (start < 0) return false
  const end = chunk.indexOf(MODULE_END, start)
  const text = chunk.slice(
    start,
    end < 0 ? start + REPOSITORY_JAVASCRIPT_LIMIT_BYTES : end,
  )
  // An evaluated module is judged by its own text and map.
  return !text.includes('eval(') && CLIENT_REFERENCE_CALL.test(text)
}

/**
 * Finds the client reference stub the `(rsc)` layer holds for one script address.
 *
 * Why it exists: a file with `'use client'` has an `(rsc)` module that is only a stub, so a server stop in it can never run on the server. Called by {@link readDevelopmentBundle} after the `(action-browser)` layer did not hold the file.
 * @param moduleTexts - The decoded modules of the entry route's server chunk.
 * @param chunk - That chunk's text.
 * @param rscScriptUrl - The `webpack-internal:///(rsc)/./<path>` address of the stop's file.
 * @returns `true` when a module with that address is a client reference stub.
 * @example
 * findNextClientReferenceStub(texts, chunk, 'webpack-internal:///(rsc)/./app/components/search.tsx') // => true for a 'use client' file
 */
export function findNextClientReferenceStub(
  moduleTexts: readonly string[],
  chunk: string,
  rscScriptUrl: string,
): boolean {
  if (definesPlainClientReference(chunk, rscScriptUrl)) return true
  return moduleTexts.some((moduleText) => {
    const urls = [...moduleText.matchAll(/^\/\/# sourceURL=(.+)$/gm)]
    return (
      urls.length > 0 &&
      sameScriptUrl(rscScriptUrl, urls.at(-1)![1]!) &&
      isNextClientReferenceStub(moduleText)
    )
  })
}
