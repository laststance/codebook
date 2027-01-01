import type { OperationNumber } from '../domainTypes'

import type { ConfiguredStop } from './configuredStops'
import { isInFunctionNamed } from './isInFunctionNamed'
import { unprovenHitWords, type UnprovenReason } from './unprovenHitWords'

/** What a Turbopack run knows of a stop that its operation did not reach. */
type MissedTurbopackStop = {
  stop: Pick<ConfiguredStop, 'participant' | 'source'>
  /** The file's text. */
  sourceText: string
  /** The operation the stop follows; 0 for the load of the entry page. */
  operationIndex: OperationNumber
  /** Whether the debugger had placed its breakpoint in some script. */
  isPlaced: boolean
  /** Whether the server loaded a script with the file after the operation; `undefined` when nobody watched that. */
  isLoaded: boolean | undefined
  /** Whether the server went on from a script with the file before the debugger had placed the breakpoint there. */
  wentOnBefore: boolean
  /** How often its breakpoint was let go on, for whatever reason. */
  hits: number
  /** Of these, the hits of which nothing proves what ran. */
  unproven: ReadonlyMap<UnprovenReason, number>
}

/** Says what is known of a line that the debugger never paused at. */
function unmetWords({
  stop: { participant },
  operationIndex,
  isPlaced,
  isLoaded,
  wentOnBefore,
}: MissedTurbopackStop): string {
  if (isPlaced && wentOnBefore)
    return 'The server went on from a script with this file before the debugger had placed the stop there, so the line may have run unseen: start the run once more.'
  if (isPlaced)
    return 'The debugger had placed the stop in what Next built, and no run of its line was seen.'
  if (participant === 'browser')
    return 'The debugger found no code of the line in the scripts that the page loaded.'
  if (isLoaded === undefined)
    return 'The debugger found no code of the line in the scripts that the server loaded.'
  const since =
    operationIndex === 0
      ? 'while the page loaded'
      : `after operation ${operationIndex}`
  return isLoaded
    ? 'The server loaded the file, and the debugger found no code at the line.'
    : `The server loaded no script with this file ${since}, and the debugger found no code of the line in those from before.`
}

/** The functions of a page that Next runs in a process of its own, and where the values they choose arrive. */
const IN_OWN_PROCESS: Readonly<Record<string, string>> = {
  generateStaticParams:
    'declare the stop in the page, which gets the values as params',
  getStaticPaths:
    'declare the stop in getStaticProps, which gets the values as params',
}

/**
 * Says of a server stop in a function that Next runs in a process of its own, where no run could see it, what to do.
 * Called by {@link missedTurbopackStopWords}, and by {@link PageStops}, which guesses at no other reason then.
 * @returns The sentence; `undefined` for any other stop.
 * @example ownProcessWords(stop, 'export function generateStaticParams() {\n  return []\n}') // => 'Next runs generateStaticParams in a process of its own, …' for a stop on line 2
 */
export function ownProcessWords(
  { participant, source }: Pick<ConfiguredStop, 'participant' | 'source'>,
  sourceText: string,
): string | undefined {
  if (participant !== 'server') return undefined
  const name = Object.keys(IN_OWN_PROCESS).find((candidate) =>
    isInFunctionNamed(sourceText, source, candidate),
  )
  return (
    name &&
    `Next runs ${name} in a process of its own, which a run does not watch: ${IN_OWN_PROCESS[name]}.`
  )
}

/**
 * Says why a stop of a Turbopack run was not reached, as far as the run knows: placed or not, its file loaded or not, or paused without a proof of what ran. No sentence says that the line did not run: a breakpoint can come later than its line.
 *
 * Why it exists: on webpack a stop that cannot pause is refused before the browser opens; on Turbopack the scripts exist only once the page is asked for, so the learner reads the reason here.
 * Called by {@link TurbopackModules}, whose sentences follow the one that names the stop. The hits that belong to another page are told there too.
 * @param missed - What the run knows.
 * @returns No, one or several sentences.
 * @example missedTurbopackStopWords({ …missed, isPlaced: true, hits: 0 }) // => ['The debugger had placed the stop in what Next built, and no run of its line was seen.']
 */
export function missedTurbopackStopWords(
  missed: MissedTurbopackStop,
): string[] {
  const { stop, sourceText, hits, unproven } = missed
  if (hits > 0) return unprovenHitWords(unproven)
  return [ownProcessWords(stop, sourceText) ?? unmetWords(missed)]
}
