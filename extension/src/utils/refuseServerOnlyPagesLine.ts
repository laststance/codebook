import { nextRefusal } from '../nextRefusals'

import type { ConfiguredStop } from './configuredStops'
import type { NextRouteFolder } from './findNextRouteFolder'
import { isInFunctionNamed } from './isInFunctionNamed'
import { nextServerOnlyFileReason } from './nextServerOnlyFileReason'
import { nextServerOnlyStopMessage } from './nextServerOnlyStopMessage'

/** The functions of a page file that Next takes out of what the browser loads, whichever bundler builds it, and what to do instead of a stop there in the browser. */
const DATA_FUNCTIONS = {
  getServerSideProps:
    'Declare it with participant "server" in a configuration version 3.',
  getStaticProps:
    'Declare it with participant "server" in a configuration version 3.',
  getStaticPaths:
    'No stop pauses there: Next runs this function apart from the visit of a page. Declare one with participant "server" in getStaticProps, which gets the values it chose as params, or explain the function from its source and say that it was not observed.',
}

/** The recovery of this refusal: nothing ran, so the one of the code, which speaks of a server that was started, would mislead. */
const RECOVERY =
  'Declare the stop as the message says, or choose another line that the page runs, then start once more. Never pick an unrelated stop to make a run succeed. Nothing was started: no development server, no browser and no input, so details.sideEffects is none. See codebook://help/repository-browser#NEXT_SERVER_ONLY_STOP.'

/**
 * Refuses a stop in the browser on a line of the Pages Router that only the server ever runs, while nothing has started.
 *
 * Why it exists: a stop that waits for its page is sealed at its pause, so nothing else would say that this one cannot come, and the run would end with a stop that was missed. The seal of a webpack run's entry page finds the same out from what Next compiled.
 * Called by {@link PageStops.collect} for each stop it makes.
 * @param stop - The declared stop.
 * @param file - Its path in the application, its text, the folder of the Pages Router where there is one, and the extensions of a page file.
 * @throws `NEXT_SERVER_ONLY_STOP` with `details.sideEffects` `none`.
 * @example refuseServerOnlyPagesLine(stop, { path: 'pages/orders.tsx', text, folder: 'pages', pageExtensions }) // throws for a line of getServerSideProps
 */
export function refuseServerOnlyPagesLine(
  { participant, source }: ConfiguredStop,
  {
    path,
    text,
    folder,
    pageExtensions,
  }: {
    path: string
    text: string
    folder: NextRouteFolder<'pages'> | undefined
    pageExtensions: readonly string[]
  },
): void {
  if (participant !== 'browser' || !folder || !path.startsWith(`${folder}/`))
    return
  const place = `${source.path}:${source.line}`
  const ofFile = nextServerOnlyFileReason(path, folder, pageExtensions)
  const inFunction = Object.entries(DATA_FUNCTIONS).find(([name]) =>
    isInFunctionNamed(text, { path, line: source.line }, name),
  )
  const message = ofFile
    ? nextServerOnlyStopMessage(place, ofFile)
    : inFunction &&
      `Declared stop ${place} cannot pause in the browser: it stands in ${inFunction[0]}, which Next runs on the server alone and leaves out of what the browser loads. ${inFunction[1]}`
  if (message)
    throw nextRefusal('NEXT_SERVER_ONLY_STOP', message, {
      details: { router: 'pages', sideEffects: 'none' },
      recovery: RECOVERY,
    })
}
