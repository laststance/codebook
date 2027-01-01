import { nextRefusal } from '../nextRefusals'

import type { ConfiguredStop } from './configuredStops'
import type { NextRouteFolder } from './findNextRouteFolder'
import { isInFunctionNamed } from './isInFunctionNamed'
import { nextServerOnlyFileReason } from './nextServerOnlyFileReason'
import { nextServerOnlyStopMessage } from './nextServerOnlyStopMessage'

/** The functions of a page file that Next takes out of what the browser loads, whichever bundler builds it. */
const DATA_FUNCTIONS = [
  'getServerSideProps',
  'getStaticProps',
  'getStaticPaths',
]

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
  const isInDataFunction = (): boolean =>
    DATA_FUNCTIONS.some((name) =>
      isInFunctionNamed(text, { path, line: source.line }, name),
    )
  const reason =
    nextServerOnlyFileReason(path, folder, pageExtensions) ??
    (isInDataFunction() ? 'server-compile' : undefined)
  if (reason)
    throw nextRefusal(
      'NEXT_SERVER_ONLY_STOP',
      nextServerOnlyStopMessage(`${source.path}:${source.line}`, reason),
      { details: { router: 'pages', sideEffects: 'none' } },
    )
}
