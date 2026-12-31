import type { StudyError } from '../errors'
import { nextRefusal } from '../nextRefusals'

import { FORMS_ON_WEBPACK } from './formsOnWebpack'
import { redactNextEntryPath } from './redactNextEntryPath'

/**
 * Builds the refusal of a Turbopack run whose entry path a page of the Pages Router answered, which the application's files did not tell before the start: a rewrite led there, or the application has more page files than Codebook reads.
 *
 * Why it exists: {@link nextBundlerOf} keeps such a run on webpack where it can see it. Here Next has started and answered, so the run ends with the words of the same table, before the browser opens.
 * Called by {@link ConfiguredBrowserRun} once Next's manifests say which router answered.
 * @param entryPath - The path the run opens first.
 * @returns `NEXT_UNSUPPORTED_SETTING` with `details.reason` `needs-webpack` and the form.
 * @example throw pagesOnTurbopackRefusal('/legacy')
 */
export function pagesOnTurbopackRefusal(entryPath: string): StudyError {
  const form = FORMS_ON_WEBPACK.find(({ id }) => id === 'pages-router')
  return nextRefusal(
    'NEXT_UNSUPPORTED_SETTING',
    `Codebook still needs webpack here: a page of the Pages Router answered ${redactNextEntryPath(entryPath)}, which the application's files did not tell before the start, and Next was started with Turbopack. Codebook stopped the server before the browser opened.`,
    {
      details: {
        reason: 'needs-webpack',
        form: 'pages-router',
        sideEffects: 'unknown',
      },
      recovery: `${form?.instead ?? ''} The owned server answered Codebook's own request for the entry page and was stopped; no browser was opened and no input was sent. See codebook://help/repository-browser#NEXT_UNSUPPORTED_SETTING.`,
    },
  )
}
