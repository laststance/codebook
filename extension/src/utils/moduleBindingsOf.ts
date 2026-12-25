import { textRegionsOf } from './textRegionsOf'

/** One name a JavaScript or TypeScript module takes from another one, or passes on from it. */
export type ModuleBinding = {
  /** The name in this module; `*` for a whole module that is passed on (`export * from`). */
  local: string
  /** The name in the other module; `*` for a whole module (`import * as limits`), `default` for its default export. */
  original: string
  /** The other module as the statement writes it: `./constants`. */
  specifier: string
  isPassedOn: boolean
}

/** An `import … from` or `export … from` statement in code whose texts are replaced by their numbers: its keyword, what it takes and the number of its module's text. The clause holds names, braces, commas and `*` alone, so no other statement is read as one. */
const FROM_STATEMENT =
  /\b(import|export)\s+(?:type\s+)?([\w$\s{},*]{1,8000}?)\s*\bfrom\s*"(\d+)"/g

/** Takes the comments out of a source and puts a number in the place of each text, so an import that is commented out, or quoted, is none. Called by {@link moduleBindingsOf}. */
function numberedTextsOf(
  text: string,
  path: string,
): { code: string; texts: string[] } {
  const texts: string[] = []
  const pieces: string[] = []
  let copiedUpTo = 0
  for (const { start, end, kind } of textRegionsOf(text, path)) {
    pieces.push(text.slice(copiedUpTo, start))
    if (kind === 'text') pieces.push(`"${texts.length}"`)
    else pieces.push(' ')
    if (kind === 'text') texts.push(text.slice(start + 1, end - 1))
    copiedUpTo = end
  }
  pieces.push(text.slice(copiedUpTo))
  return { code: pieces.join(''), texts }
}

/** Reads the names between the braces of a statement: `a`, `a as b`, `type a`. Called by {@link moduleBindingsOf}. @example namesInBraces('{ a, b as c }') // => [{ local: 'a', original: 'a' }, { local: 'c', original: 'b' }] */
function namesInBraces(
  clause: string,
): Pick<ModuleBinding, 'local' | 'original'>[] {
  const inside = /\{([^}]*)\}/.exec(clause)?.[1] ?? ''
  return inside.split(',').flatMap((part) => {
    const names = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part)
    const original = names?.[1]
    return original ? [{ original, local: names[2] ?? original }] : []
  })
}

/** Reads the names before the braces of a statement: `* as limits`, `*`, and a default import. Called by {@link moduleBindingsOf}. @example namesBeforeBraces('React, { useState }') // => [{ local: 'React', original: 'default' }] */
function namesBeforeBraces(
  clause: string,
): Pick<ModuleBinding, 'local' | 'original'>[] {
  const outside = clause.replace(/\{[^}]*\}/, '')
  const whole = /\*(?:\s+as\s+([\w$]+))?/.exec(outside)
  const byDefault = /^\s*([\w$]+)/.exec(outside)?.[1]
  return [
    ...(byDefault ? [{ local: byDefault, original: 'default' }] : []),
    ...(whole ? [{ local: whole[1] ?? '*', original: '*' }] : []),
  ]
}

/**
 * Lists the names a JavaScript or TypeScript source takes from other modules or passes on, so the definition of a quoted name is looked for where the name comes from.
 * Called by {@link definitionsOfQuotedNames} for a source that quotes a name it does not declare, and for a module that passes names on.
 * @param source - The source's lines and its path, which names the language.
 * @returns The names in source order; an empty list for a source of another language.
 * @example
 * moduleBindingsOf({ path: 'a.ts', lines: ["import { ROWS as rows } from './constants'"] }) // => [{ local: 'rows', original: 'ROWS', specifier: './constants', isPassedOn: false }]
 */
export function moduleBindingsOf({
  path,
  lines,
}: {
  path: string
  lines: readonly string[]
}): ModuleBinding[] {
  const { code, texts } = numberedTextsOf(lines.join('\n'), path)
  const bindings: ModuleBinding[] = []
  for (const [, keyword, clause, number] of code.matchAll(FROM_STATEMENT)) {
    const specifier = texts[Number(number)]
    if (clause === undefined || specifier === undefined) continue
    for (const names of [
      ...namesBeforeBraces(clause),
      ...namesInBraces(clause),
    ])
      bindings.push({ ...names, specifier, isPassedOn: keyword === 'export' })
  }
  return bindings
}
