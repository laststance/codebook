import type { MaskedSource, TextRange } from './maskedSource'
import { sourceImportBindings } from './sourceImportBindings'
import { tokenTextOf } from './sourceTokens'

/** The calls of React that answer the component they are given. `useMemo` is none: it answers what its function returns. */
const WRAPPER_NAME = /^(?:memo|forwardRef)$/
/** The longest import of React that is read, in characters. */
const IMPORT_MAX_CHARS = 2_000
/** The words behind which a name is declared; `*` stands before that of a generator. */
const DECLARING_WORDS: ReadonlySet<string> = new Set(
  'function * class const let var enum interface type namespace'.split(' '),
)

/** Finds the imports from `react` by the tokens of a source, so none in a comment or a text counts. Called by {@link createReactWrapperTest}. @returns The ranges from `import` to the module's name. @example reactImportsOf(source) // => [{ start: 0, end: 28 }] for `import { memo } from 'react'` */
function reactImportsOf({ text, tokens }: MaskedSource): TextRange[] {
  const imports: TextRange[] = []
  let start = -1
  for (const [index, kind] of tokens.kinds.entries()) {
    const word = tokenTextOf(text, tokens, index)
    // The last `import` before a module's name begins its statement.
    if (word === 'import') start = tokens.starts[index]!
    const end = tokens.ends[index]!
    const isReact = kind === 'opaque' && /^(["'])react\1$/.test(word)
    if (isReact && start !== -1 && end - start < IMPORT_MAX_CHARS)
      imports.push({ start, end })
    // A text or a semicolon ends the statement.
    if (kind === 'opaque' || kind === 'semicolon') start = -1
  }
  return imports
}

/**
 * Makes the test whether a call is React's own `memo` or `forwardRef`, so the body of a component named for a secret (`ExtensionToken`) can be read line by line.
 *
 * Why so strict: any other function of that name may answer what the function it is given returns, which can be the secret itself.
 * How: the source imports the name from `react`, or calls it on the name it gives the whole module, and writes that name nowhere else than in a use. A second declaration, a parameter or an assignment of the name, wherever it stands, answers no.
 * Called by {@link codeSecretRangesOf} once for a source; the source is read when the first such call is asked for.
 *
 * @param source - The source.
 * @returns The test; it takes the token of the called name.
 * @example createReactWrapperTest(source)(7) // => true for the `memo` of `import { memo } from 'react'; const Token = memo(…)`
 */
export function createReactWrapperTest(
  source: MaskedSource,
): (callee: number) => boolean {
  const { text, tokens } = source
  const textOf = (index: number): string => tokenTextOf(text, tokens, index)
  /** The token before another one; a comment between them says nothing about either. */
  const before = (index: number): number => {
    let previous = index - 1
    while (tokens.kinds[previous] === 'comment') previous -= 1
    return previous
  }
  let imports: readonly TextRange[] | undefined
  const importedAs = new Map<string, string>()
  const areUses = new Map<string, boolean>()
  /** What a name imports from `react`: `memo`, or `default` and `*` for all of it. */
  const importOf = (name: string): string | undefined => {
    if (!imports) {
      imports = reactImportsOf(source)
      for (const { start, end } of imports)
        for (const [local, { exported }] of sourceImportBindings(
          text.slice(start, end),
        ).names)
          importedAs.set(local, exported)
    }
    return importedAs.get(name)
  }
  /** Whether a token of a name uses it: its import, or a place where a sign of a use follows. */
  const isUse = (index: number, follower: RegExp): boolean =>
    (imports ?? []).some(
      ({ start, end }) =>
        start <= tokens.starts[index]! && tokens.starts[index]! < end,
    ) ||
    (follower.test(textOf(index + 1)) &&
      !DECLARING_WORDS.has(textOf(before(index))))
  /** Whether a name stands only where it is used. */
  const isOnlyUsed = (name: string, follower: RegExp): boolean => {
    const known = areUses.get(name)
    if (known !== undefined) return known
    const isUsed = tokens.kinds.every(
      (kind, index) =>
        kind !== 'word' || textOf(index) !== name || isUse(index, follower),
    )
    areUses.set(name, isUsed)
    return isUsed
  }
  return (callee) => {
    const name = textOf(callee)
    if (!WRAPPER_NAME.test(name)) return false
    const dot = before(callee)
    const isMember = textOf(dot) === '.'
    const holderAt = before(dot)
    const holder = textOf(holderAt)
    const isImported = isMember
      ? /^(?:default|\*)$/.test(importOf(holder) ?? '') &&
        textOf(before(holderAt)) !== '.' &&
        isOnlyUsed(holder, /^\.$/)
      : importOf(name) === name
    return isImported && isOnlyUsed(name, /^[(<]$/)
  }
}
