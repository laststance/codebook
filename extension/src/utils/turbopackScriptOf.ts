import { sha256 } from '../runtimeSupport/utils/sha256'

import { turbopackMapOf, type TurbopackMap } from './turbopackMapSectionAt'
import { turbopackChunkOf, type TurbopackChunk } from './turbopackModuleAt'
import type { TurbopackRefusal } from './turbopackRefusal'

/** A script of a Turbopack run with its map, read once for all pauses in it. Made by {@link turbopackScriptOf}. */
export type TurbopackScript = {
  /** The address it was announced under. */
  scriptUrl: string
  /** Its file in the build folder. */
  chunkPath: string
  /** The hash of its text. */
  hash: string
  chunk: TurbopackChunk
  map: TurbopackMap
}

/**
 * Reads a script of a Turbopack run and its map, before any place of it is asked about.
 *
 * Why it exists: reading a large chunk takes a second on a busy machine, and a line in it can run many times. So the run reads each script once and asks {@link bundleOfTurbopackChunk} for every pause.
 * Called by {@link TurbopackScripts}, once {@link readTurbopackChunk} has proven that the files are the script's.
 * @param files - The script's text and address, its file, and the text of the map beside it.
 * @returns The script, or the reason why nothing in it can be proven.
 * @example
 * const read = turbopackScriptOf({ scriptText, scriptUrl, chunkPath, mapText })
 * if (read.kind === 'script') bundleOfTurbopackChunk({ script: read.script, … })
 */
export function turbopackScriptOf({
  scriptText,
  scriptUrl,
  chunkPath,
  mapText,
}: {
  scriptText: string
  scriptUrl: string
  chunkPath: string
  mapText: string
}): { kind: 'script'; script: TurbopackScript } | TurbopackRefusal {
  const read = turbopackChunkOf(scriptText)
  if (read.kind === 'refused') return read
  const readMap = turbopackMapOf(mapText)
  if (readMap.kind === 'refused') return readMap
  return {
    kind: 'script',
    script: {
      scriptUrl,
      chunkPath,
      hash: sha256(scriptText),
      chunk: read.chunk,
      map: readMap.map,
    },
  }
}
