import type { OneBasedLine } from '../domainTypes'

import type { TokenizedSource } from './functionBodiesOf'
import { tokenFrom } from './sourcePlaces'
import { tokenTextOf } from './sourceTokens'

/** A name a `use` takes from another module of the crate. */
type RustUse = {
  /** The module of the file the `use` stands in, `''` for the file itself. */
  within: string
  /** Where the name comes from, as seen from the file: `crate::ship`, `super::berth`, `self::tests`. */
  module: string
  /** What it is called there; `*` for every name of the module. */
  exported: string
  /** What it is called here. */
  local: string
}
/** What a Rust source says of its modules. */
type RustModules = {
  uses: readonly RustUse[]
  /** The module a line stands in that the file writes out itself (`mod tests { … }`), by its path in the file; `''` for the file itself. A name tells which one on a line that holds several. */
  moduleAt: (line: OneBasedLine, name?: string) => string
}

const PATH_SIGN = '::'
/** Joins the parts of a path. Called by the readers below. @example pathOf(['crate', 'ship']) // => 'crate::ship' */
const pathOf = (parts: readonly string[]): string => parts.join(PATH_SIGN)
/** Cuts a path into its parts. Called by the readers below. @example partsIn('crate::ship') // => ['crate', 'ship'] */
const partsIn = (path: string): string[] =>
  path.split(PATH_SIGN).filter(Boolean)

/** Cuts the inside of a list at the commas that stand in no list of their own. Called by {@link takenBy}. @example itemsOf('Ship, berth::{A, B}') // => ['Ship', ' berth::{A, B}'] */
function itemsOf(list: string): string[] {
  const items = ['']
  let depth = 0
  for (const sign of list) {
    if (sign === '{') depth += 1
    if (sign === '}') depth -= 1
    if (sign === ',' && depth === 0) items.push('')
    else items[items.length - 1] += sign
  }
  return items.filter((item) => item.trim())
}
/** Lists what a `use` takes, each with the path before it. Called by {@link rustModulesOf}. @example takenBy('crate::ship::{Ship, Berth as Place}') // => [{ path: ['crate', 'ship'], exported: 'Ship', local: 'Ship' }, { path: ['crate', 'ship'], exported: 'Berth', local: 'Place' }] */
function takenBy(
  tree: string,
  before: readonly string[] = [],
): { path: string[]; exported: string; local: string }[] {
  const open = tree.indexOf('{')
  if (open !== -1) {
    const path = [...before, ...partsIn(tree.slice(0, open).trim())]
    return itemsOf(tree.slice(open + 1, tree.lastIndexOf('}'))).flatMap(
      (item) => takenBy(item, path),
    )
  }
  const [taken = '', local] = tree.trim().split(' as ')
  const path = [...before, ...partsIn(taken)]
  const exported = path.pop()
  // `ship::{self}` takes the module, which is no type.
  return exported === undefined || exported === 'self'
    ? []
    : [{ path, exported, local: local ?? exported }]
}
/** Says where a path leads, as seen from the file; `undefined` for one that leads into another crate. Called by {@link rustModulesOf}. @param within - The module of the file the path is written in. @param modules - The modules the file declares, by their paths in it. @example pathFromFile(['super', 'Row'], ['tests'], modules) // => ['self', 'Row'] */
function pathFromFile(
  path: readonly string[],
  within: readonly string[],
  modules: ReadonlySet<string>,
): string[] | undefined {
  const [first = '', ...others] = path
  if (first === 'crate') return [...path]
  if (first !== 'self' && first !== 'super')
    return modules.has(pathOf([...within, first]))
      ? ['self', ...within, ...path]
      : undefined
  const rest = first === 'self' ? others : path
  const steps = rest.findIndex((part) => part !== 'super')
  const up = steps === -1 ? rest.length : steps
  const isInFile = up <= within.length
  return isInFile
    ? ['self', ...within.slice(0, within.length - up), ...rest.slice(up)]
    : [...rest.slice(within.length)]
}

/** The token of a name on a line, and the first one of the line where it does not stand there. Called by {@link rustModulesOf}. */
function tokenOnLine(
  { text, tokens, lineStarts }: TokenizedSource,
  line: OneBasedLine,
  name: string | undefined,
): number {
  const first = tokenFrom(tokens.starts, lineStarts[line - 1] ?? 0)
  const last = tokenFrom(tokens.starts, lineStarts[line] ?? text.length)
  for (let at = first; at < last; at += 1)
    if (tokenTextOf(text, tokens, at) === name) return at
  return first
}

/**
 * Reads which names a Rust source takes from other modules of its crate, and which modules it writes out itself.
 *
 * Why: two modules of a crate often have a type of one name, and only the path of a `use` tells which one is meant. Read are the words of the source, so a `use` in a comment or a text takes nothing.
 * Called by {@link sourceTypesOf}.
 *
 * @param source - The source with its tokens.
 * @returns The names, each with the module it comes from, and the module a line stands in.
 * @example
 * rustModulesOf(tokenizedSourceOf(['use crate::ship::Ship as Boat;'], 'src/row.rs')).uses
 * // => [{ within: '', module: 'crate::ship', exported: 'Ship', local: 'Boat' }]
 */
export function rustModulesOf(source: TokenizedSource): RustModules {
  const { text, tokens } = source
  const words = Array.from(tokens.kinds.keys()).filter(
    (token) => tokens.kinds[token] !== 'comment',
  )
  const wordAt = (at: number): string =>
    tokenTextOf(text, tokens, words[at] ?? -1)
  const modules = new Set<string>()
  /** The path of each module that is written out, by its opening brace. */
  const bodies = new Map<number, readonly string[]>([[-1, []]])
  /** The module right around a token; `undefined` for one in a function, a type or a list. */
  const moduleAround = (token: number): readonly string[] | undefined =>
    bodies.get(tokens.parents[token] ?? -1)
  const readModule = (at: number, within: readonly string[]): void => {
    const path = [...within, wordAt(at + 1)]
    modules.add(pathOf(path))
    if (wordAt(at + 2) === '{') bodies.set(words[at + 2]!, path)
  }
  const treeFrom = (at: number): string => {
    let tree = ''
    for (let next = at + 1; next < words.length; next += 1) {
      const word = wordAt(next)
      if (word === ';') break
      tree += word === 'as' ? ' as ' : word
    }
    return tree
  }
  const found: { at: number; within: readonly string[] }[] = []
  for (const [at, token] of words.entries()) {
    const within = moduleAround(token)
    if (!within) continue
    if (wordAt(at) === 'mod') readModule(at, within)
    if (wordAt(at) === 'use') found.push({ at, within })
  }
  return {
    uses: found.flatMap(({ at, within }) =>
      takenBy(treeFrom(at)).flatMap(({ path, exported, local }) => {
        const from = pathFromFile(path, within, modules)
        return from
          ? [{ within: pathOf(within), module: pathOf(from), exported, local }]
          : []
      }),
    ),
    moduleAt: (line, name) => {
      let holder = tokens.parents[tokenOnLine(source, line, name)] ?? -1
      while (!bodies.has(holder)) holder = tokens.parents[holder] ?? -1
      return pathOf(bodies.get(holder)!)
    },
  }
}
