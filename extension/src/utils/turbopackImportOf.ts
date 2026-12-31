import { mapSchema, type BundleSource } from '../repositoryBundle'

import {
  offsetOfPlace,
  placedTextOf,
  SOURCE_LINE_END,
  withoutMark,
} from './placedText'
import { sourceImportBindings } from './sourceImportBindings'
import { walkSourceMapSegments } from './walkSourceMapSegments'

/** An inspected path that begins with an import of the module. */
type TurbopackImport = {
  /** The import's name in the source. */
  name: string
  /** What reads the path in the code that ran; `undefined` when the compiled name of the import is not known. */
  expression: string | undefined
}

/** The first name of an inspected path, and the member behind it: `format` and `short` of `format.short.name`. */
const PATH =
  /^([\p{ID_Start}$_][\p{ID_Continue}$]*)(?:\.([\p{ID_Start}$_][\p{ID_Continue}$]*))?/u
/** How Turbopack writes the use of an import: the variable of the module's object, and the export that is read from it. */
const IMPORTED_USE = /(__TURBOPACK__[\w$]+)(?:\[("(?:[^"\\]|\\.)*")\])?/y

/** A place in both texts: what follows it in the source, and the import that was compiled there. */
type ImportedUse = { source: string; variable: string; member?: string }

/**
 * Lists where the module that ran uses what it imports.
 * Called by {@link turbopackImportOf}. The bundle's map is the module's own part of its chunk's map, so no use of another module is among them.
 */
function importedUsesOf({
  javascript,
  source,
  sourceMap,
  mapSource,
}: BundleSource): ImportedUse[] {
  const map = mapSchema.parse(JSON.parse(sourceMap))
  const sourceIndex = map.sources.indexOf(mapSource)
  const script = placedTextOf(javascript)
  const original = placedTextOf(withoutMark(source), SOURCE_LINE_END)
  const uses: ImportedUse[] = []
  walkSourceMapSegments(map.mappings, (segment) => {
    if (segment.original?.sourceIndex !== sourceIndex) return
    const read = offsetOfPlace(original, segment.original)
    const ran = offsetOfPlace(script, {
      line: segment.generatedLine,
      column: segment.generatedColumn,
    })
    if (read === undefined || ran === undefined) return
    IMPORTED_USE.lastIndex = ran
    const [, variable, member] = IMPORTED_USE.exec(javascript) ?? []
    if (variable !== undefined)
      uses.push({ source: original.text.slice(read), variable, member })
  })
  return uses
}

/** Tells whether a text begins with a name, and not with a longer one. */
const beginsWith = (text: string, name: string): boolean =>
  text.startsWith(name) && !/^[\p{ID_Continue}$]/u.test(text.slice(name.length))

/** Gives the one item that all of a list are; `undefined` for an empty list and for several. */
function onlyOneOf(items: readonly string[]): string | undefined {
  const [first, ...others] = new Set(items)
  return others.length === 0 ? first : undefined
}

/** Gives the expressions that were compiled where the source has a name. */
const expressionsAt = (uses: readonly ImportedUse[], name: string): string[] =>
  uses
    .filter((use) => use.member !== undefined && beginsWith(use.source, name))
    .map(({ variable, member }) => `${variable}[${member}]`)

/** Gives what a path of a whole imported module (`import * as dates`) reads: the module's object where the code uses it as a whole, else the one member that the code reads. */
function namespaceExpressionOf(
  uses: readonly ImportedUse[],
  path: string,
  name: string,
  member: string | undefined,
): string | undefined {
  const whole = onlyOneOf(
    uses
      .filter((use) => use.member === undefined && beginsWith(use.source, name))
      .map(({ variable }) => variable),
  )
  if (whole !== undefined) return `${whole}${path.slice(name.length)}`
  if (member === undefined) return undefined
  const read = onlyOneOf(expressionsAt(uses, `${name}.${member}`))
  return read && `${read}${path.slice(name.length + 1 + member.length)}`
}

/**
 * Gives the expression that an inspected import was compiled to in a Turbopack module.
 *
 * Why it exists: Turbopack reads an import from an object that it names after the module's file (`__TURBOPACK__imported__module__…["total"]`), so the source's name is unknown at the pause, or, worse, is one of the page's own: `status` would read the browser's. The request in the source (`./orders`) stands nowhere in the compiled code; the map leads from each use of the name to its expression.
 * Called at a proven pause of a Turbopack run, before the path is evaluated: an import without an expression reads "not available", never what the plain name gives.
 * @param path - The inspected path.
 * @param bundle - The bundle of the pause ({@link bundleOfTurbopackChunk}).
 * @returns
 * - the import's name and the expression for the whole path
 * - the name with `expression: undefined` for an import that the module does not use, or uses in two ways
 * - `undefined` for a path that begins with no import: it is read as it stands
 * @example
 * turbopackImportOf('total.sum', bundle)  // => { name: 'total', expression: '__TURBOPACK__imported__module__$5b$project$5d2f$lib…["total"].sum' }
 * turbopackImportOf('orders', bundle)     // => undefined, for a local variable
 */
export function turbopackImportOf(
  path: string,
  bundle: BundleSource,
): TurbopackImport | undefined {
  const [, name, member] = PATH.exec(path) ?? []
  const imported =
    name === undefined
      ? undefined
      : sourceImportBindings(bundle.source).names.get(name)
  if (name === undefined || !imported) return undefined
  const uses = importedUsesOf(bundle)
  if (imported.exported === '*')
    return { name, expression: namespaceExpressionOf(uses, path, name, member) }
  const read = onlyOneOf(expressionsAt(uses, name))
  return { name, expression: read && `${read}${path.slice(name.length)}` }
}
