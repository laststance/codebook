import { extname } from 'node:path'

import {
  WIKI_CODE_EXTENSIONS,
  WIKI_ROUTE_DECLARED_NAMES_LIMIT_BYTES,
} from '../constants'

import { declaredNamesOf } from './declaredNamesOf'

/** Start of the line {@link declaredNamesLineOf} writes; the byte limit counts from here to the closing brace. */
const DECLARED_NAMES_LINE_PREFIX = 'Declared names: '
/** The bytes of `,"a":["b"]`, the shortest entry there is. */
const SHORTEST_ENTRY_BYTES = 10
const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  '',
  ...WIKI_CODE_EXTENSIONS,
])

/**
 * Writes the line of the names that the offered sources declare, for the request that chooses files: whole sources in offered order, as many as fit.
 * Why: a path says little about a file and its first lines are imports or a licence; what it declares says what it does.
 * Called by `routePromptOf` with the sources its request offers. A source without a declared name is left out, and so is one whose names do not fit in the room that is left; the request says that both happen.
 * @param offeredSources - The sources the request lists, in the order it lists them, each path once.
 * @param limitBytes - The most bytes of the line, for a model that takes a smaller request.
 * @returns The line without its newline, or undefined when no name is to be listed.
 * @example
 * declaredNamesLineOf([{ path: 'cart.py', lines: ['class Cart:', '    def add(self, item):'] }]) // => 'Declared names: {"cart.py":["Cart","add"]}'
 */
export function declaredNamesLineOf(
  offeredSources: readonly { path: string; lines: readonly string[] }[],
  limitBytes: number = WIKI_ROUTE_DECLARED_NAMES_LIMIT_BYTES,
): string | undefined {
  const entries: string[] = []
  let bytes = Buffer.byteLength(lineOf([]))
  for (const { path, lines } of offeredSources) {
    // Not even the shortest entry fits any more.
    if (bytes + SHORTEST_ENTRY_BYTES > limitBytes) break
    if (!CODE_EXTENSIONS.has(extname(path).toLowerCase())) continue
    const names = declaredNamesOf(lines, path)
    if (!names.length) continue
    const entry = `${JSON.stringify(path)}:${JSON.stringify(names)}`
    const entryBytes = Buffer.byteLength(entry) + (entries.length ? 1 : 0)
    if (bytes + entryBytes > limitBytes) continue
    entries.push(entry)
    bytes += entryBytes
  }
  return entries.length ? lineOf(entries) : undefined
}

/** Joins entries into the names line. @param entries - `"path":[names]` texts. @returns The line, e.g. `Declared names: {"a.js":["f"]}`. */
function lineOf(entries: readonly string[]): string {
  return `${DECLARED_NAMES_LINE_PREFIX}{${entries.join(',')}}`
}
