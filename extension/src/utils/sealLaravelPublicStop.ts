import { extname, join } from 'node:path'

import { REPOSITORY_SOURCE_LIMIT_BYTES } from '../constants'
import type { DevelopmentBundle } from '../developmentServerAdapter'
import { StudyError } from '../errors'
import type { RepositoryConfiguration } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { buildIdentityScriptMap } from './buildIdentityScriptMap'
import { filesBelow } from './filesBelow'
import {
  type BuiltScriptOfSource,
  mapReferenceOf,
  placesInBuiltScript,
} from './laravelBuiltScript'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import { sourceMapMappedPositions } from './sourceMapMappedPositions'

/** Where PHP serves files from, as a path below the application's folder begins. */
const WEB_ROOT = 'public/'

/** What the browser runs as a script. */
const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set(['.js', '.mjs'])

/** A stop of the page in a script that PHP serves. */
export type LaravelPublicStop = {
  /** The application's real folder. */
  packageRoot: string
  /** The stop's file below that folder. */
  path: string
  source: RepositoryConfiguration['source']
  citationEndLine: number
  /** The origin of the page, from which its scripts are loaded. */
  origin: string
  signal: AbortSignal
  /** Builds the error for a stop that cannot be shown: a refusal before the start, a failure after it. */
  refuse: (reason: 'stop-file' | 'stop-line', message: string) => StudyError
}

/** Tells whether a file of the application is one that PHP serves as it stands. @example isServedByPhp('public/js/cart.js') // => true */
export const isServedByPhp = (path: string): boolean =>
  path.startsWith(WEB_ROOT)

/** The script that runs, and its map with the stop's file as the source at `sourceIndex`. */
type ScriptOfStop = {
  path: string
  javascript: string
  mappings: string
  names: string[]
  sourceCount: number
  sourceIndex: number
}

/** Tells whether a map leads to the cited lines of the stop. */
const holdsCode = (
  { source, citationEndLine }: LaravelPublicStop,
  mappings: string,
  sourceIndex: number,
): boolean =>
  sourceMapMappedPositions(mappings, sourceIndex, source.line, citationEndLine)
    .positions.length > 0

/** Takes a file below `public/` as the script it is. */
function ownScript(stop: LaravelPublicStop, text: string): ScriptOfStop {
  const { path, source, refuse } = stop
  if (!SCRIPT_EXTENSIONS.has(extname(path)))
    throw refuse(
      'stop-file',
      `"${source.path}" is no script of its own, so the page cannot pause in it. Declare a stop in a .js file that the page loads.`,
    )
  if (mapReferenceOf(text) !== undefined)
    throw refuse(
      'stop-file',
      `"${source.path}" is a built script with a source map, and the editor shows the files it was built from. Declare the stop in one of them.`,
    )
  const map = JSON.parse(
    buildIdentityScriptMap({
      sourcePath: source.path,
      sourceText: text,
      scriptText: text,
      startLine: 0,
      startColumn: 0,
    }),
  )
  return {
    path: path.slice(WEB_ROOT.length),
    javascript: text,
    mappings: map.mappings,
    names: [],
    sourceCount: 1,
    sourceIndex: 0,
  }
}

/** Lists every place of the built scripts whose map names the stop's file, by the scripts' paths. No number of files ends the search, since uploads and other assets can lie there by the thousand and a search that was cut would say that no script names the file; links are not followed, and the run's signal ends one that takes too long. */
async function placesOf(
  stop: LaravelPublicStop,
): Promise<BuiltScriptOfSource[]> {
  const { packageRoot, path, signal } = stop
  const places: BuiltScriptOfSource[] = []
  for await (const entry of filesBelow(
    join(packageRoot, 'public'),
    () => false,
    signal,
  )) {
    const isFile = !entry.isLink && !entry.isFolder
    if (isFile && SCRIPT_EXTENSIONS.has(extname(entry.path)))
      places.push(
        ...(await placesInBuiltScript({
          packageRoot,
          scriptPath: entry.path,
          sourcePath: join(packageRoot, path),
          signal,
        })),
      )
  }
  // The system lists a folder in any order; two runs over one build say the same.
  return places.sort((left, right) => left.path.localeCompare(right.path, 'en'))
}

/**
 * Words why no place of the built scripts holds the stop's file as it stands now.
 * Called by {@link builtScript}.
 * @param path - The stop's file as the article cites it.
 * @param places - The places whose map names it, at least one.
 * @returns That the maps hold no text of the file, which a build with the same settings would not change, or that they hold another one.
 * @example notCurrentSentence('resources/js/app.js', places) // => 'The page's scripts were built from another version of "resources/js/app.js" …'
 */
function notCurrentSentence(
  path: string,
  places: readonly BuiltScriptOfSource[],
): string {
  const isTextKnown = places.some(
    ({ map, sourceIndex }) =>
      typeof map.sourcesContent?.[sourceIndex] === 'string',
  )
  return isTextKnown
    ? `The page's scripts were built from another version of "${path}" than the one that stands there now. Build them again (\`npm run build\`), then start again.`
    : `The source map of \`public/${places[0]?.path}\` names "${path}" and does not hold its text (\`sourcesContent\`), so Codebook cannot tell whether the script was built from the file as it stands now. Building again changes that only when the build writes the text into the map: without \`sourcemapExcludeSources\` in the Vite config, without a \`nosources-\` devtool in webpack, with \`inlineSources\` in TypeScript.`
}

/** Finds the one built script that holds the code of the stop's file as it stands now. */
async function builtScript(
  stop: LaravelPublicStop,
  text: string,
): Promise<ScriptOfStop> {
  const { source, refuse } = stop
  const places = await placesOf(stop)
  if (places.length === 0)
    throw refuse(
      'stop-file',
      `No script below \`public/\` has a source map that names "${source.path}", so Codebook cannot find its lines in the code that the page runs. Built scripts have one after \`build: { sourcemap: true }\` in the Vite config, or \`mix.sourceMaps()\` under Laravel Mix, and a new build. Without one, declare stops in PHP alone.`,
    )
  const current = places.filter(
    ({ map, sourceIndex }) => map.sourcesContent?.[sourceIndex] === text,
  )
  // webpack names a file once for each part of it, and only one part holds the lines of the stop.
  const place =
    current.find(({ map, sourceIndex }) =>
      holdsCode(stop, map.mappings, sourceIndex),
    ) ?? current[0]
  if (!place) throw refuse('stop-file', notCurrentSentence(source.path, places))
  const scripts = new Set(current.map(({ path }) => `\`public/${path}\``))
  if (scripts.size > 1)
    throw refuse(
      'stop-file',
      `The code of "${source.path}" stands in ${scripts.size} built scripts, ${[...scripts].join(' and ')}, and Codebook cannot tell which of them the page runs. Declare the stop in a file that is built into one script, or in PHP.`,
    )
  const { map } = place
  return {
    path: place.path,
    javascript: place.javascript,
    mappings: map.mappings,
    names: map.names,
    sourceCount: map.sources.length,
    sourceIndex: place.sourceIndex,
  }
}

/** Refuses a stop on lines of which the script holds no code. */
function requireCode(
  stop: LaravelPublicStop,
  { mappings, sourceIndex, path }: ScriptOfStop,
): void {
  if (holdsCode(stop, mappings, sourceIndex)) return
  const { source, citationEndLine, refuse } = stop
  const lines =
    citationEndLine > source.line
      ? `lines ${source.line} to ${citationEndLine}`
      : `line ${source.line}`
  const place = isServedByPhp(stop.path)
    ? `"${source.path}" holds no code on ${lines}`
    : `\`public/${path}\`, the script that the page runs, holds no code of "${source.path}" ${lines}`
  throw refuse('stop-line', `${place}. Take a line where a statement begins.`)
}

/**
 * Finds the script of a page's stop among the files that PHP serves, and seals the stop in it.
 *
 * Why it exists: without a dev server the page runs what stands below `public/`: a script somebody wrote there, whose lines are its own, or a built one, whose source map says which lines of the project it holds. Both are files, so the stop is judged before anything of the project runs.
 * Called by {@link chooseLaravelScripts} before the learner is asked, and by the adapter of a Laravel page for the seal.
 * @param stop - The application, the stop's file and lines, the page's origin, and how an error is worded.
 * @returns The sealed bundle: the served script, unchanged, with a map that names the stop's file by its real path.
 * @throws What `stop.refuse` builds, `SOURCE_CHANGED` for a file with other bytes than the cited ones.
 * @example (await sealLaravelPublicStop(stop)).bundle.scriptUrl // => 'http://localhost:52011/build/assets/app-DBhLsMjE.js'
 */
export async function sealLaravelPublicStop(
  stop: LaravelPublicStop,
): Promise<DevelopmentBundle> {
  const started = performance.now()
  const { packageRoot, path, source, origin, signal } = stop
  const text = await readRepositoryBuildText(
    packageRoot,
    path,
    REPOSITORY_SOURCE_LIMIT_BYTES,
    signal,
  ).catch(() => {
    signal.throwIfAborted()
    throw stop.refuse(
      'stop-file',
      `"${source.path}" could not be read as a text of the application: it is not there, a link leads to it, or it is too long.`,
    )
  })
  if (sha256(text) !== source.hash)
    throw new StudyError(
      'SOURCE_CHANGED',
      `"${source.path}" holds other bytes than the article cites.`,
    )
  const script = isServedByPhp(path)
    ? ownScript(stop, text)
    : await builtScript(stop, text)
  requireCode(stop, script)
  const sourcePath = join(packageRoot, path)
  const { sourceIndex, javascript } = script
  // The other files keep a place in the map, so that the stop's keeps its number.
  const sources = Array.from({ length: script.sourceCount }, (_, index) =>
    index === sourceIndex ? sourcePath : `webpack-source:///${index}`,
  )
  const scriptUrl = `${origin}/${script.path.split('/').map(encodeURIComponent).join('/')}`
  const chunkHash = sha256(javascript)
  return {
    bundle: {
      sourcePath,
      mapSource: sourcePath,
      scriptUrl,
      source: text,
      javascript,
      sourceMap: JSON.stringify({
        version: 3,
        file: '',
        sourceRoot: '',
        sources,
        sourcesContent: sources.map((_, index) =>
          index === sourceIndex ? text : '',
        ),
        names: script.names,
        mappings: script.mappings,
      }),
      chunkPath: '',
      chunkHash,
    },
    discovery: {
      readBytes: Buffer.byteLength(javascript),
      durationMs: performance.now() - started,
      candidates: [scriptUrl],
      manifestHash: chunkHash,
    },
  }
}
