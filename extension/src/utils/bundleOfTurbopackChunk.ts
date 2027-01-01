import { readFileSync } from 'node:fs'
import { posix, win32 } from 'node:path'

import type { BundleSource } from '../repositoryBundle'

import { filePathsOfSource } from './filePathsOfSource'
import type { FlatServedMap } from './flattenIndexedSourceMap'
import { isInsideFolder } from './isInsideFolder'
import {
  isWithin,
  offsetOfPlace,
  placedTextOf,
  SOURCE_LINE_END,
  withoutMark,
  type GeneratedPlace,
  type PlacedText,
  type TextRange,
} from './placedText'
import { realPathOf } from './realPathOf'
import { turbopackMapMismatchOf } from './turbopackMapMismatchOf'
import { turbopackMapSectionAt } from './turbopackMapSectionAt'
import { turbopackModuleAt, type TurbopackModule } from './turbopackModuleAt'
import { refusedPause, type TurbopackRefusal } from './turbopackRefusal'
import type { TurbopackScript } from './turbopackScriptOf'
import {
  walkSourceMapSegments,
  type SourceMapSegment,
} from './walkSourceMapSegments'

/** A pause in a Turbopack run, and the stop it may belong to. */
interface TurbopackPause {
  /** The script that ran, with its map, from {@link turbopackScriptOf}. */
  script: TurbopackScript
  /** The paused place, zero-based. */
  place: GeneratedPlace
  /** The folder Next builds into, absolute. */
  buildFolder: string
  /** The stop's file, absolute. */
  sourcePath: string
  /** Its text, as the learner sees it. */
  sourceText: string
  /** The file that Turbopack compiled, absolute, when that is not the stop's own: the built file of a library, whose map leads on to the stop's file. */
  builtPath?: string
}

/** How paths are read; a test on another system hands in those of Windows. */
interface PathReading {
  platform: NodeJS.Platform
  realPathOf: (path: string) => string | undefined
  /** The text of a file; nothing for one that is not there. */
  textOf: (path: string) => string | undefined
}

/** Reads a file whole for {@link isNamedTwice}. */
function textOf(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/** A pause that is proven to be in the stop's file. */
type ProvenPause = {
  kind: 'bundle'
  /** The module that ran. Its range and the script name it among its copies. */
  module: TurbopackModule
  /** What {@link createBundleVerifier} takes: the whole script, and of its map the module's own part. */
  bundle: BundleSource
}

/** What the map says about the module that ran: its segments and the source that the paused place comes from. */
type MappedModule = {
  segments: readonly SourceMapSegment[]
  sourceIndex: number
}

/** Refuses a module that is no source file: a stand-in, a list of actions, an entry that Next writes. */
function generatedModuleRefusal({
  name,
  path,
  kind,
}: TurbopackModule): TurbopackRefusal | undefined {
  // Next puts the page's stand-in for a Server Action beside the action's file, under `data:<hash>`, and gives it the map of that file.
  if (posix.basename(path).startsWith('data:'))
    return refusedPause('server-action-stand-in', `Module ${name}`)
  return kind === 'ecmascript'
    ? undefined
    : refusedPause('generated-module', `Module ${name}`)
}

/** Lists the segments of a flat map in the order of the script. */
function segmentsOf(map: FlatServedMap): readonly SourceMapSegment[] {
  const segments: SourceMapSegment[] = []
  walkSourceMapSegments(map.mappings, (segment) => segments.push(segment))
  return segments
}

/** Gives the segment that a place belongs to: the last one of its line that begins by then. */
const segmentAt = (
  segments: readonly SourceMapSegment[],
  { line, column }: GeneratedPlace,
): SourceMapSegment | undefined =>
  segments.findLast(
    ({ generatedLine, generatedColumn }) =>
      generatedLine === line && generatedColumn <= column,
  )

/** Reads what the map says about the paused place, once its section is known to be the part of the module that ran. Called by {@link bundleOfTurbopackChunk}. */
function mappedModuleOf(
  script: PlacedText,
  place: GeneratedPlace,
  module: TurbopackModule,
  section: { start: GeneratedPlace; map: FlatServedMap },
): { kind: 'mapped'; mapped: MappedModule } | TurbopackRefusal {
  const start = offsetOfPlace(script, section.start)
  // A section that begins in front of the module belongs to another one; this one has no map.
  if (start === undefined || !isWithin(module.range, start))
    return refusedPause('place-unmapped', `Nothing maps ${module.name}`)
  const segments = segmentsOf(section.map)
  const original = segmentAt(segments, place)?.original
  return original
    ? {
        kind: 'mapped',
        mapped: { segments, sourceIndex: original.sourceIndex },
      }
    : refusedPause('place-unmapped', `Line ${place.line} of the script`)
}

/**
 * Whether a module's name is the one of a file. The name begins at Turbopack's root, which can lie above the application and holds the build folder.
 * @example isNameOfFile('app/page.tsx', '/work/shop/app/page.tsx', '/work/shop/.next/dev', reading) // => true
 */
function isNameOfFile(
  name: string,
  file: string,
  buildFolder: string,
  { platform, realPathOf: realPath }: PathReading,
): boolean {
  const isWindows = platform === 'win32'
  const written = isWindows ? file.replaceAll('\\', '/') : file
  if (!written.endsWith(`/${name}`)) return false
  const root = file.slice(0, -name.length)
  return isInsideFolder(
    realPath(root) ?? root,
    realPath(buildFolder) ?? buildFolder,
    isWindows ? win32 : posix,
  )
}

/** Whether two paths lead to one file, by the spelling that the disk has for each. */
const isSameFile = (
  first: string,
  second: string,
  { realPathOf: realPath }: PathReading,
): boolean => (realPath(first) ?? first) === (realPath(second) ?? second)

/** Gives the file that a source of the map stands for: the stop's own where it can be that one. Called by {@link otherSourceRefusal}. */
const fileAmong = (
  files: readonly string[],
  { sourcePath }: TurbopackPause,
  reading: PathReading,
): string | undefined =>
  files.find((candidate) => isSameFile(candidate, sourcePath, reading)) ??
  files[0]

/** Refuses a paused place whose module or source is not the stop's file with the text that the learner sees. */
function otherSourceRefusal(
  pause: TurbopackPause,
  module: TurbopackModule,
  map: FlatServedMap,
  sourceIndex: number,
  reading: PathReading,
): TurbopackRefusal | undefined {
  const files = filePathsOfSource(
    map.sources[sourceIndex],
    pause.buildFolder,
    reading.platform,
  )
  const file = fileAmong(files, pause, reading)
  const compiledPath = pause.builtPath ?? file ?? ''
  if (
    file === undefined ||
    !isNameOfFile(module.path, compiledPath, pause.buildFolder, reading)
  )
    return refusedPause(
      'name-and-map-disagree',
      `Module ${module.name}, map ${map.sources[sourceIndex]}`,
    )
  if (!isSameFile(file, pause.sourcePath, reading))
    return refusedPause('other-file', `The place is in ${file}`)
  return isNamedTwice(files, pause, reading)
    ? refusedPause('two-files', `${files.length} folders can hold the file`)
    : otherTextRefusal(map.sourcesContent?.[sourceIndex], pause)
}

/** Whether a source that names no folder can be a second file with the text of the stop's, so that the map tells neither from the other. Called by {@link otherSourceRefusal}; a source with its whole path can be one file alone. */
const isNamedTwice = (
  files: readonly string[],
  { sourcePath, sourceText }: TurbopackPause,
  reading: PathReading,
): boolean =>
  files.some(
    (file) =>
      !isSameFile(file, sourcePath, reading) &&
      reading.textOf(file) === sourceText,
  )

/** Gives what a module's code holds in front of a place. */
const textBefore = (
  script: PlacedText,
  { start }: TextRange,
  place: GeneratedPlace,
): string => script.text.slice(start, offsetOfPlace(script, place))

/** Refuses a map that holds another text of the stop's file than the learner sees, or none. */
function otherTextRefusal(
  text: string | null | undefined,
  { sourcePath, sourceText }: TurbopackPause,
): TurbopackRefusal | undefined {
  if (typeof text !== 'string')
    return refusedPause('map-unreadable', `No text of ${sourcePath}`)
  // A file's mark at its beginning is no part of what is compiled.
  return withoutMark(text) === withoutMark(sourceText)
    ? undefined
    : refusedPause('source-changed', `Another text of ${sourcePath} ran`)
}

/** Writes the module's map for the verifier: the stop's file under the path of the stop, any other source by its place in the list, without its text. */
function mapForVerifier(
  map: FlatServedMap,
  sourceIndex: number,
  { sourcePath, sourceText }: TurbopackPause,
): string {
  const isStopFile = (index: number): boolean => index === sourceIndex
  return JSON.stringify({
    version: 3,
    file: '',
    sourceRoot: '',
    sources: map.sources.map((_, index) =>
      isStopFile(index) ? sourcePath : `turbopack:///other-source/${index}`,
    ),
    sourcesContent: map.sources.map((_, index) =>
      isStopFile(index) ? sourceText : '',
    ),
    names: map.names,
    mappings: map.mappings,
  })
}

/**
 * Proves that a place that paused in a Turbopack chunk is a line of the stop's file, or says why it is not known to be.
 *
 * Why it exists: in a Turbopack run a stop is set by file and line, and the debugger binds it wherever a map leads there: in the copy of another layer, in the page's stand-in for a Server Action, in the same path of another application. So the pause counts only when the module that holds the place, the map's part for it, the file on that map and the words of the module and of the paused statement all agree.
 * Called at each pause of a Turbopack run, by {@link TurbopackModules}.
 * @param pause - The script with its map, the place, and the stop's file with the text the learner sees.
 * @param reading - How paths are read.
 * @returns The module and the bundle that the run seals, or the reason why the pause is not counted.
 * @example
 * const proof = bundleOfTurbopackChunk({ script, place, buildFolder, sourcePath, sourceText })
 * if (proof.kind === 'bundle') createBundleVerifier(proof.bundle)
 */
export function bundleOfTurbopackChunk(
  pause: TurbopackPause,
  reading: PathReading = { platform: process.platform, realPathOf, textOf },
): ProvenPause | TurbopackRefusal {
  const { place, sourcePath, sourceText } = pause
  const { chunk, map: chunkMap, scriptUrl, chunkPath, hash } = pause.script
  const { script } = chunk
  const found = turbopackModuleAt(chunk, place)
  if (found.kind === 'refused') return found
  const { module } = found
  const generated = generatedModuleRefusal(module)
  if (generated) return generated
  // A module's own map does not count the sign as the end of a line, V8 does: behind it every place is a line off.
  if (/[\u2028\u2029]/.test(textBefore(script, module.range, place)))
    return refusedPause('line-separator', `Line ${place.line} of the script`)
  const cut = turbopackMapSectionAt(chunkMap, place)
  if (cut.kind === 'refused') return cut
  const { map } = cut.section
  const read = mappedModuleOf(script, place, module, cut.section)
  if (read.kind === 'refused') return read
  const { sourceIndex } = read.mapped
  const other = otherSourceRefusal(pause, module, map, sourceIndex, reading)
  if (other) return other
  const mismatch = turbopackMapMismatchOf({
    script,
    source: placedTextOf(withoutMark(sourceText), SOURCE_LINE_END),
    ...read.mapped,
    names: map.names,
    statement: module.statement,
  })
  if (mismatch) return mismatch
  return {
    kind: 'bundle',
    module,
    bundle: {
      sourcePath,
      mapSource: sourcePath,
      scriptUrl,
      source: sourceText,
      javascript: script.text,
      sourceMap: mapForVerifier(map, sourceIndex, pause),
      chunkPath,
      chunkHash: hash,
      ownPart: module.range,
      strictCommentPositions: true,
    },
  }
}
