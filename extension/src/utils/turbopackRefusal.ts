/**
 * Why a place that paused in a Turbopack run proves nothing about the learner's file, so that the pause is not counted. The list is closed: whoever words a refusal for the learner has a sentence for each.
 *
 * The script that paused ({@link turbopackChunkOf}, {@link turbopackModuleAt}):
 * - `script-too-large`, `script-too-slow`: it is larger than is read, or reading it took longer than a pause can wait ({@link TurbopackScripts})
 * - `script-unreadable`: the parser cannot read it
 * - `hot-update`: Next sent one module alone, after a file was edited during the run
 * - `not-a-chunk`: it does not list modules in a way that is known
 * - `no-module`: the place is Turbopack's own code around the modules
 * - `merged-module`: several modules share the code
 * - `module-name-unreadable`, `layer-unknown`: the module's name does not say which file it is, or in which layer it runs
 *
 * The files it was loaded from ({@link readTurbopackChunk}):
 * - `react-stand-in`: a script that React makes for its own stack traces
 * - `address-unknown`: the address leads to no file of the build
 * - `outside-build-folder`: it leads out of the build folder
 * - `files-unreadable`: the script or its map cannot be read there, a link or a file past the size limit included
 * - `map-not-named`: the script names no map beside it
 * - `chunk-replaced`: the file holds another text than the one that ran, or one of the two was replaced while they were read
 *
 * What the map says ({@link bundleOfTurbopackChunk}):
 * - `map-unreadable`, `map-too-large`
 * - `place-unmapped`: the compiler wrote the place itself, no line of the file stands for it
 * - `generated-module`: the module is no source file, such as the stand-in for a Client Component on the server
 * - `server-action-stand-in`: the page's stand-in for a Server Action, which runs in the server alone
 * - `name-and-map-disagree`: the module's name and its map name two files
 * - `other-file`: it is another file than the one of the stop
 * - `two-files`: the map names no folder, and the file stands with the same text in two that it can mean
 * - `source-changed`: it was compiled from another text than the learner sees
 * - `line-separator`: a Unicode sign in the file, in front of the line, ends a line for the debugger and none for the map
 * - `compiler-statement`: the statement is the compiler's own, such as the one it writes for an import; none of its words stands where the map leads
 * - `map-of-another-build`: script and map do not belong together
 */
type TurbopackRefusalReason =
  | 'script-too-large'
  | 'script-too-slow'
  | 'script-unreadable'
  | 'hot-update'
  | 'not-a-chunk'
  | 'no-module'
  | 'merged-module'
  | 'module-name-unreadable'
  | 'layer-unknown'
  | 'react-stand-in'
  | 'address-unknown'
  | 'outside-build-folder'
  | 'files-unreadable'
  | 'map-not-named'
  | 'chunk-replaced'
  | 'map-unreadable'
  | 'map-too-large'
  | 'place-unmapped'
  | 'generated-module'
  | 'server-action-stand-in'
  | 'name-and-map-disagree'
  | 'other-file'
  | 'two-files'
  | 'source-changed'
  | 'line-separator'
  | 'compiler-statement'
  | 'map-of-another-build'

/** A refusal of the proof of a Turbopack pause: its reason, and what was seen, for the journal. */
export type TurbopackRefusal = {
  kind: 'refused'
  reason: TurbopackRefusalReason
  detail: string
}

/** Makes a refusal. Called by each step of the proof. @example refusedPause('no-module', 'Line 1 is no module') // => { kind: 'refused', reason: 'no-module', detail: 'Line 1 is no module' } */
export const refusedPause = (
  reason: TurbopackRefusalReason,
  detail: string,
): TurbopackRefusal => ({ kind: 'refused', reason, detail })
