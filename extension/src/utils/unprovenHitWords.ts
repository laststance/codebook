import type { UnknownExecutionReason } from './executionOfTurbopackServerPause'
import type { TurbopackRefusal } from './turbopackRefusal'

/** Why a hit of a Turbopack run counts for no stop: its place or its caller is not proven, or something else ran the line than what the stop is declared for. */
export type UnprovenReason =
  | TurbopackRefusal['reason']
  | UnknownExecutionReason
  | 'route-handler'
  | 'page-code'

const CHANGED =
  'The file changed during the run, and a new run shows the new code.'
const BUILT_ANEW =
  'Next built the script around the line anew while it ran, so nothing proves which line it was; a new run reads the new build.'
const TOO_LARGE =
  'The script that Next built around the line is too large to be checked against the file while the application waits.'
const STAND_IN =
  "The line ran in a stand-in that Next writes for the file, and not in the file's own code."
const OF_THE_COMPILER =
  'The debugger paused at code that the compiler wrote, which is no line of the file.'
const UNREADABLE =
  'Nothing in the script that Next built proves that it is this line of the file.'
const UNKNOWN_CALLER =
  'Nothing that Next keeps beside a request tells that the line ran for the drawing of a page, a Server Action or a route handler.'

/** What a chat reads for each reason, after the count of the hits. Several reasons can mean the same to the learner. */
const WORDS: Readonly<Record<UnprovenReason, string>> = {
  'hot-update': CHANGED,
  'source-changed': CHANGED,
  'chunk-replaced': BUILT_ANEW,
  'map-of-another-build': BUILT_ANEW,
  'script-too-large': TOO_LARGE,
  'map-too-large': TOO_LARGE,
  'script-too-slow':
    'The script that Next built around the line could not be read in time while the application waited.',
  'server-action-stand-in': STAND_IN,
  'generated-module': STAND_IN,
  'react-stand-in': STAND_IN,
  'line-separator':
    'A Unicode line separator (U+2028 or U+2029) stands in the file in front of the line, and the debugger counts it as the end of a line where the compiler does not: write it as \\u2028 or \\u2029.',
  'compiler-statement': OF_THE_COMPILER,
  'place-unmapped': OF_THE_COMPILER,
  'other-file':
    'The debugger paused in another file, into which it had placed the stop.',
  'two-files':
    'Before version 16.5 Next names this file without its folder, and a second folder holds the same file with the same text, so nothing tells which of the two ran: declare the stop in a file that only the application has.',
  'name-and-map-disagree': UNREADABLE,
  'script-unreadable': UNREADABLE,
  'not-a-chunk': UNREADABLE,
  'no-module': UNREADABLE,
  'merged-module': UNREADABLE,
  'module-name-unreadable': UNREADABLE,
  'layer-unknown': UNREADABLE,
  'address-unknown': UNREADABLE,
  'outside-build-folder': UNREADABLE,
  'files-unreadable': UNREADABLE,
  'map-not-named': UNREADABLE,
  'map-unreadable': UNREADABLE,
  'module-loading':
    'The line ran as a file was loaded, or in a timer or callback that a file started then, and not for a page or a Server Action: declare the stop inside the component or function that runs on every render.',
  'caller-unknown': UNKNOWN_CALLER,
  'phase-differs': UNKNOWN_CALLER,
  'layer-differs': UNKNOWN_CALLER,
  'not-for-a-request':
    'Next ran the line for work of its own, such as filling a cache, and not for the request of a page.',
  'route-handler':
    "A route handler ran the line, and the stop belongs to a page: declare it in the route handler's own file, or in code that the page alone runs.",
  'page-code':
    "A page ran the line, and the stop belongs to the route handler: declare it in the handler's own function.",
}

/**
 * Says why hits of a stop did not count although the debugger paused at its breakpoint.
 *
 * Why it exists: on Turbopack a pause counts only when the script and Next's own frames prove what ran. A stop that is missed for want of that proof has to read otherwise than one whose line never ran.
 * Called by {@link TurbopackModules} for a stop that its operation did not reach.
 * @param reasons - How often each reason was met.
 * @returns One sentence for each meaning, in the order in which it was met first, with the names of the reasons for whoever reports it.
 * @example unprovenHitWords(new Map([['hot-update', 2]])) // => ['Codebook let its breakpoint go on 2 times (hot-update). The file changed during the run, and a new run shows the new code.']
 */
export function unprovenHitWords(
  reasons: ReadonlyMap<UnprovenReason, number>,
): string[] {
  const met = new Map<string, { count: number; names: string[] }>()
  for (const [reason, count] of reasons) {
    const words = WORDS[reason]
    const { count: before, names } = met.get(words) ?? { count: 0, names: [] }
    met.set(words, { count: before + count, names: [...names, reason] })
  }
  return [...met].map(
    ([words, { count, names }]) =>
      `Codebook let its breakpoint go on ${count} ${count === 1 ? 'time' : 'times'} (${names.join(', ')}). ${words}`,
  )
}
