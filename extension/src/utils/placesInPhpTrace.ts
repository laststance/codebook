import type { OneBasedLine } from '../domainTypes'
import type { PhpCall } from '../phpDebugTypes'

/** The end of a function's name: `total` of `App\Cart->total` and of `App\Cart::total`. */
const CLASS_BEFORE_NAME = /^.*(?:->|::)/s
/** What Xdebug writes behind the name of `call_user_func`: the place of the call. */
const PLACE_BEHIND_NAME = /:\{.*\}$/s
/** Where the stack of a fiber begins: Xdebug's own word, and the call by which PHP lists it. */
const FIBER = /^(?:\{fiber:.*\}|Fiber->(?:start|resume|throw))$/s
/** The methods that stand in for a missing one. */
const STAND_IN = /^__call(?:Static)?$/
/** Up to 3.2, Xdebug counts a call that `__call` stands in for as two. */
const COUNTS_CALL_TWICE = /^3\.[0-2]\./

/** One call of either list: the plain name of its function, and the line it stands at, 0 where nobody knows it. */
type Call = { name: string; line: OneBasedLine }

/** Names a function as both lists do. PHP and Xdebug name the class of an anonymous object and the place of a closure in ways of their own, so both are left out. Called by {@link placesInPhpTrace}. @example plainNameOf('App\\Cart->total') // => 'total' */
function plainNameOf(where: string): string {
  if (FIBER.test(where)) return '{fiber}'
  if (where.includes('{closure')) return '{closure}'
  return where.replace(PLACE_BEHIND_NAME, '').replace(CLASS_BEFORE_NAME, '')
}

/** PHP's calls with the line each one stands at, which PHP tells with the call that it made, and `{main}` at the end. Called by {@link placesInPhpTrace}. */
const standingCalls = (calls: readonly PhpCall[]): Call[] =>
  [...calls, { where: '{main}', line: 0 }].map(({ where }, place) => ({
    name: plainNameOf(where),
    line: calls[place - 1]?.line ?? 0,
  }))

/** Cuts a list behind the first call that fits; the whole list without one. */
function upTo(calls: Call[], ends: (call: Call) => boolean): Call[] {
  const last = calls.findIndex(ends)
  return last === -1 ? calls : calls.slice(0, last + 1)
}

const haveOneName = (call: Call, other: Call): boolean =>
  call.name === other.name
const haveOneLine = (call: Call, other: Call): boolean =>
  haveOneName(call, other) &&
  (call.line === 0 || other.line === 0 || call.line === other.line)

/** Finds each call of a list in a longer one, in order and as early as it can stand there. Called by {@link onlyPlaces}. @returns The places, or nothing when one call is not found. */
function firstPlaces(
  calls: readonly Call[],
  longer: readonly Call[],
  fits: (call: Call, other: Call) => boolean,
): number[] | undefined {
  const places: number[] = []
  let at = 0
  for (const call of calls) {
    while (at < longer.length && !fits(call, longer[at]!)) at += 1
    if (at === longer.length) return undefined
    places.push(at)
    at += 1
  }
  return places
}

/** Gives the places of the calls that can stand at one place alone: counted from the paused call and from the program's start they are the same. Called by {@link placesInPhpTrace}. */
function onlyPlaces(
  calls: readonly Call[],
  longer: readonly Call[],
  fits: (call: Call, other: Call) => boolean,
): Array<number | undefined> {
  const first = firstPlaces(calls, longer, fits)
  const last = firstPlaces(calls.toReversed(), longer.toReversed(), fits)
    ?.map((place) => longer.length - 1 - place)
    .toReversed()
  return calls.map((_, level) =>
    first && last && first[level] === last[level] ? first[level] : undefined,
  )
}

/**
 * Finds the frames of the editor's call stack in PHP's own list of the calls.
 *
 * Why it exists: the editor shows Xdebug's stack, and only PHP tells the arguments of a call. PHP's list has more calls: every generator that yields from the paused one, and the method a closure was made of when `__call` stands in for it. Counted by its number alone, a frame would show the arguments of another function.
 * Called by {@link PhpValueReader} once for a pause, when somebody opens a frame that calls the paused one.
 *
 * @param stack - Xdebug's stack, the paused call first.
 * @param calls - PHP's calls, the paused one first; each with the line it was made on.
 * @param xdebugVersion - An Xdebug before 3.3 also counts a call through `__call` twice, so nothing below the first one can be told.
 * @returns For each frame its place in PHP's list, where `{main}` stands behind the last call; `undefined` for a frame that could stand at two places, or at none.
 * @example placesInPhpTrace([{ where: 'leaf', line: 5 }, { where: 'send', line: 7 }], [{ where: 'leaf', line: 6 }, { where: 'parts', line: 7 }, { where: 'send', line: 9 }], '3.5.3') // => [0, 2]
 */
export function placesInPhpTrace(
  stack: readonly PhpCall[],
  calls: readonly PhpCall[],
  xdebugVersion: string,
): Array<number | undefined> {
  let shown = stack.map(({ where, line }) => ({
    name: plainNameOf(where),
    line,
  }))
  let listed = standingCalls(calls)
  // The stack of a fiber ends where the fiber was started; PHP goes on with who started it.
  if (shown.at(-1)?.name === '{fiber}')
    listed = upTo(listed, ({ name }) => name === '{fiber}')
  if (COUNTS_CALL_TWICE.test(xdebugVersion)) {
    const standsIn = ({ name }: Call): boolean => STAND_IN.test(name)
    shown = upTo(shown, standsIn)
    listed = upTo(listed, standsIn)
  }
  const byName = onlyPlaces(shown, listed, haveOneName)
  // A function that calls itself stands there several times, at different lines.
  const byLine = onlyPlaces(shown, listed, haveOneLine)
  return stack.map((_, level) =>
    // The paused call is the first one of both lists, whatever stands below it.
    level === 0 ? 0 : (byName[level] ?? byLine[level]),
  )
}
