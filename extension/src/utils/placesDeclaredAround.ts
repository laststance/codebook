import { lineAt } from './sourcePlaces'
import { sourceTokensOf, tokenTextOf, type SourceTokens } from './sourceTokens'
import { textRegionsOf } from './textRegionsOf'

/** A script as it ran, with its tokens and the token a frame is paused at. */
type PausedText = { script: string; tokens: SourceTokens; pausedToken: number }

/** Lists the brackets a token stands in, from the innermost outward. @example bracketsAround(tokens, 7) // => [5, 1] */
function bracketsAround({ parents }: SourceTokens, token: number): number[] {
  const brackets: number[] = []
  for (
    let bracket = parents[token] ?? -1;
    bracket !== -1;
    bracket = parents[bracket] ?? -1
  )
    brackets.push(bracket)
  return brackets
}

/** Finds the next token that is no comment. @example tokenAfter(tokens, 3) // => 4 */
function tokenAfter({ kinds }: SourceTokens, token: number): number {
  let next = token + 1
  while (kinds[next] === 'comment') next++
  return next
}

/** Tells whether a bracket that closed holds the names a statement declares: `const { title } = note`, `for (const [id] of ids)`. @example isPattern(text, brace) // => true for the brace of `const { title } = note` */
function isPattern({ script, tokens }: PausedText, close: number): boolean {
  const next = tokenAfter(tokens, close)
  const word = tokenTextOf(script, tokens, next)
  if (word === '=') return tokenTextOf(script, tokens, next + 1) !== '='
  return word === 'of' || word === 'in'
}

/** Tells whether what stands behind a closed `(…)`, the body of a function, a loop or a `catch`, holds the pause. @example isBodyPaused(text, brackets, 4, 9) // => false for the parameters of a function that ended before the pause */
function isBodyPaused(
  { script, tokens, pausedToken }: PausedText,
  pausedIn: ReadonlySet<number>,
  bracket: number,
  close: number,
): boolean {
  if (bracket > pausedToken) return false
  const next = tokenAfter(tokens, close)
  const body =
    tokenTextOf(script, tokens, next) === '=>' ? tokenAfter(tokens, next) : next
  if (tokenTextOf(script, tokens, body) === '{') return pausedIn.has(body)
  // A body without braces goes on to the next `;` or `,` beside it.
  const level = tokens.parents[bracket]
  for (let token = body; token < pausedToken; token++)
    if (
      tokens.parents[token] === level &&
      (tokens.kinds[token] === 'semicolon' || tokens.kinds[token] === 'comma')
    )
      return false
  return true
}

/**
 * Tells which places of a script can declare a variable that a paused frame sees, by the script's brackets alone.
 *
 * Why it exists: V8 lists a variable of an outer function only when an inner one uses it. When the source map says that some `title2` stands for `title`, only its place tells whether the code at the pause means it, although V8 does not list it, or whether it belongs to another function. Called by {@link renamedVariableReader}.
 * @param script - The text that ran.
 * @param pausedAt - Where the frame is paused in it.
 * @returns A test of one place: `false` only where a function, a block or a value that ended, or that begins behind the pause, holds it; `true` for every other place, also where the brackets do not tell.
 * @example
 * const isAround = placesDeclaredAround('const a2 = 1; function f(b2) {} g()', 32)
 * [isAround(6), isAround(25)] // => [true, false]
 */
export function placesDeclaredAround(
  script: string,
  pausedAt: number,
): (offset: number) => boolean {
  const tokens = sourceTokensOf(script, textRegionsOf(script, 'ran.js'))
  const text = { script, tokens, pausedToken: lineAt(tokens.starts, pausedAt) }
  const pausedIn = new Set(bracketsAround(tokens, text.pausedToken))
  return (offset) => {
    // The outermost bracket that holds the place and not the pause.
    const apart = bracketsAround(tokens, lineAt(tokens.starts, offset))
      .filter((bracket) => !pausedIn.has(bracket))
      .at(-1)
    if (apart === undefined) return true
    const close = tokens.pairs[apart] ?? -1
    if (close === -1) return true
    return tokenTextOf(script, tokens, apart) === '('
      ? isBodyPaused(text, pausedIn, apart, close)
      : isPattern(text, close)
  }
}
