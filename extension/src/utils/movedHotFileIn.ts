import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'

import { LARAVEL_HOT_FILE, LARAVEL_VITE_PLUGIN_PACKAGE } from '../constants'

import {
  isNode,
  parsedScriptOf,
  partOf,
  partsOf,
  type SyntaxNode,
  wordOf,
} from './parsedScriptOf'

/** Lists a syntax node and everything in it. @example [...nodesIn(program)].length // => 12 */
function* nodesIn(node: SyntaxNode): Generator<SyntaxNode> {
  yield node
  for (const part of Object.values(node).flat())
    if (isNode(part)) yield* nodesIn(part)
}

/** The names under which a config imports laravel-vite-plugin itself, not one of its helpers. @example pluginNamesIn(program) // => Set { 'laravel' } */
function pluginNamesIn(program: SyntaxNode): ReadonlySet<string> {
  const names = new Set<string>()
  for (const node of partsOf(program, 'body')) {
    if (wordOf(partOf(node, 'source'), 'value') !== LARAVEL_VITE_PLUGIN_PACKAGE)
      continue
    for (const specifier of partsOf(node, 'specifiers')) {
      const isPlugin =
        specifier.type === 'ImportDefaultSpecifier' ||
        wordOf(partOf(specifier, 'imported'), 'name') === 'default'
      const name = wordOf(partOf(specifier, 'local'), 'name')
      if (isPlugin && name !== undefined) names.add(name)
    }
  }
  return names
}

/** Reads what an object literal says for a name: its text, or nothing for a name that is not there or that holds no plain text. */
function plainTextOf(
  properties: readonly SyntaxNode[],
  name: string,
): string | undefined {
  const property = properties.find((each) => {
    const key = partOf(each, 'key')
    return (wordOf(key, 'name') ?? wordOf(key, 'value')) === name
  })
  const value = partOf(property, 'value')
  return value?.type === 'StringLiteral' ? wordOf(value, 'value') : undefined
}

/** The option of one call of the plugin that places the hot file elsewhere, when the call says so in plain text. */
function placingOptionOf(call: SyntaxNode): string | undefined {
  const properties = partsOf(partsOf(call, 'arguments')[0], 'properties')
  // What is spread in, or computed, can say anything.
  const isPlain = properties.every(
    ({ type, computed }) => type === 'ObjectProperty' && computed !== true,
  )
  if (!isPlain) return undefined
  const hotFile = plainTextOf(properties, 'hotFile')
  const folder = plainTextOf(properties, 'publicDirectory')
  if (hotFile !== undefined)
    return posix.normalize(hotFile) === LARAVEL_HOT_FILE ? undefined : 'hotFile'
  // The plugin takes the slashes before its web root away.
  return folder === undefined ||
    posix.join(folder.trim().replace(/^\/+/, ''), 'hot') === LARAVEL_HOT_FILE
    ? undefined
    : 'publicDirectory'
}

/**
 * Finds a Vite config that tells laravel-vite-plugin in plain text to keep its hot file elsewhere than in `public/hot`.
 *
 * Why it exists: the plugin overwrites that file when Vite listens and deletes it when the process ends, whoever wrote it. Codebook looks only at `public/hot` for a dev server of the learner, so the run could take away theirs. Such a project is told before anything starts. Only what stands in the call of the plugin counts; a value that is computed, passed on or imported is judged at run time, by where the plugin writes ({@link HotFileWriteGuard}).
 * Called by the adapter of a Laravel page ({@link LARAVEL_DEV_ADAPTER}).
 *
 * @param path - The config; one that cannot be read is Vite's to complain about.
 * @returns The option's name; `undefined` when the text does not say that the file is elsewhere.
 * @example await movedHotFileIn('/repo/vite.config.ts') // => 'hotFile' for laravel({ input: 'a.js', hotFile: 'storage/vite.hot' })
 */
export async function movedHotFileIn(
  path: string,
): Promise<string | undefined> {
  const text = await readFile(path, 'utf8').catch(() => '')
  const program = parsedScriptOf(text, path, 0)
  if (!program) return undefined
  const names = pluginNamesIn(program)
  for (const node of nodesIn(program)) {
    const isCall =
      node.type === 'CallExpression' &&
      names.has(wordOf(partOf(node, 'callee'), 'name') ?? '')
    const option = isCall ? placingOptionOf(node) : undefined
    if (option !== undefined) return option
  }
  return undefined
}
