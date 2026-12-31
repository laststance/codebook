import type { Protocol } from 'devtools-protocol'

import { mapSchema, type BundleSource } from '../repositoryBundle'

import type { inspectConfiguredValues } from './inspectConfiguredValues'
import { mappedIdentifiersOf } from './mappedIdentifiersOf'
import { ownModuleText } from './ownModuleText'
import {
  frameScopesOf,
  renamedVariableReader,
  type RenamedVariable,
} from './renamedVariableReader'
import { turbopackImportOf } from './turbopackImportOf'
import { webpackImportPathOf } from './webpackImportPathOf'

/** Says how the compiled code names what an inspected path begins with. */
type CompiledNameReader = NonNullable<
  Parameters<typeof inspectConfiguredValues>[5]
>

/** What {@link compiledNameReader} reads: the module that ran and the paused frame. */
type PausedBundle = {
  bundle: BundleSource
  frame: Pick<Protocol.Debugger.CallFrame, 'location' | 'scopeChain'>
  /** The paths the stop inspects. */
  paths: readonly string[]
  /** Asks the debugger for the own properties of a scope's object, which are its variables. */
  propertiesOf(
    objectId: string,
  ): Promise<Protocol.Runtime.GetPropertiesResponse>
}

/**
 * Prepares the reading of inspected names at a pause: a variable the compiler renamed as the module's map proves it, and an import through what the bundler made of it.
 * Called by {@link ConfiguredBrowserRun} once for each stop, before {@link inspectConfiguredValues}.
 * @param paused - The module, the frame and the inspected paths.
 * @returns A reader of one path, as {@link inspectConfiguredValues} asks it.
 * @example
 * const compiledNameOf = await compiledNameReader({ bundle, frame, paths: ['total'], propertiesOf })
 * compiledNameOf('total') // => { name: 'total', compiledPath: 'orders__WEBPACK_IMPORTED_MODULE_2__.total' }
 */
export async function compiledNameReader(
  paused: PausedBundle,
): Promise<CompiledNameReader> {
  const { bundle } = paused
  const renamedVariableOf = await renamedVariableReader({
    ...paused,
    script: ownModuleText(bundle),
    sourceMap: bundle.sourceMap,
  })
  if (bundle.ownPart) return turbopackNameReader(paused, renamedVariableOf)
  return (path) =>
    renamedVariableOf(path) ??
    webpackImportPathOf(path, bundle.source, bundle.javascript)
}

/** Lists the names that a module gives to variables of its own, wherever they stand in it. */
function ownNamesOf(bundle: BundleSource): ReadonlySet<string> {
  const map = mapSchema.parse(JSON.parse(bundle.sourceMap))
  return new Set(
    mappedIdentifiersOf(ownModuleText(bundle), map)
      ?.filter(({ identifier, sourceName }) => identifier === sourceName)
      .map(({ sourceName }) => sourceName),
  )
}

/**
 * Reads the names of a Turbopack module, in which an import is no variable at all: its plain name is unknown at the pause, or is one of the page's own, such as `status`.
 * So an import is read through its compiled expression or not at all. A variable of the module's own that hides the import comes first; one that hides it and cannot be seen from here leaves the name uncertain.
 * Called by {@link compiledNameReader}.
 */
async function turbopackNameReader(
  paused: PausedBundle,
  renamedVariableOf: Awaited<ReturnType<typeof renamedVariableReader>>,
): Promise<CompiledNameReader> {
  const { bundle } = paused
  const imports = new Map(
    paused.paths.map((path) => [path, turbopackImportOf(path, bundle)]),
  )
  if (![...imports.values()].some(Boolean)) return renamedVariableOf
  const scopes = (await frameScopesOf(paused)) ?? []
  const isInScope = (name: string): boolean =>
    scopes.some(({ variables }) => variables.has(name))
  const ownNames = ownNamesOf(bundle)
  return (path) => {
    const renamed = renamedVariableOf(path)
    const imported = imports.get(path)
    if (!imported || isOfTheModule(renamed) || isInScope(imported.name))
      return renamed
    return imported.expression === undefined || ownNames.has(imported.name)
      ? { kind: 'unknown-import' }
      : { kind: 'renamed', compiledPath: imported.expression }
  }
}

/** Whether a name stands, or may stand, for a variable of the module's own, and not for the object of what it imports. */
const isOfTheModule = (renamed: RenamedVariable | undefined): boolean =>
  renamed?.kind === 'uncertain' ||
  (renamed?.kind === 'renamed' &&
    !renamed.compiledPath.startsWith('__TURBOPACK__'))
