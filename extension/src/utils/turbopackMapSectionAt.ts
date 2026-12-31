import { StudyError } from '../errors'
import { DEFAULT_SOURCE_MAP_LIMITS } from '../sourceMapLimits'

import {
  flattenIndexedSourceMap,
  validateIndexedStructure,
  type FlatServedMap,
  type FlattenRefusals,
  type IndexedSection,
} from './flattenIndexedSourceMap'
import type { GeneratedPlace } from './placedText'
import { refusedPause, type TurbopackRefusal } from './turbopackRefusal'

/** The part of a chunk's map that says where the code around a place comes from. */
type TurbopackMapSection = {
  /** Where the part begins in the script. */
  start: GeneratedPlace
  /** That part alone as a flat map, whose places are those of the whole script. */
  map: FlatServedMap
}

/** Carries a refusal out of the flattening, whose readers throw what they refuse with. Thrown through {@link REFUSALS} alone. */
class SectionRefusal extends StudyError {
  constructor(readonly refusal: TurbopackRefusal) {
    super('SOURCE_UNAVAILABLE', refusal.detail)
  }
}

const REFUSALS: FlattenRefusals = {
  mapLimit: (limit, value) =>
    new SectionRefusal(refusedPause('map-too-large', `${limit} over ${value}`)),
  mapUnreadable: (problem) =>
    new SectionRefusal(refusedPause('map-unreadable', problem)),
}

/** Whether a section begins at a place or before it. */
const beginsBy = ({ offset }: IndexedSection, place: GeneratedPlace): boolean =>
  offset.line < place.line ||
  (offset.line === place.line && offset.column <= place.column)

/** The map of a chunk, checked whole: its parts in the order of the script. */
export type TurbopackMap = readonly IndexedSection[]

/** Runs a step of the flattening, and gives what it refuses with as a refusal of the proof. */
function orRefusal<Value>(step: () => Value): Value | TurbopackRefusal {
  try {
    return step()
  } catch (error) {
    return error instanceof SectionRefusal
      ? error.refusal
      : refusedPause('map-unreadable', `The map is no JSON: ${String(error)}`)
  }
}

/**
 * Reads the map of a chunk and checks the whole of it, so that a section out of order cannot take the place of the right one.
 * Turbopack writes an empty `sources` beside the sections, which the standard does not foresee and which says nothing.
 * Called by {@link turbopackScriptOf}, once for all pauses in the chunk.
 * @param mapText - The map as it stands beside the chunk.
 * @returns The map, or the reason why it is not believed.
 * @example
 * const read = turbopackMapOf(mapText)
 * if (read.kind === 'map') read.map.length // => 5
 */
export function turbopackMapOf(
  mapText: string,
): { kind: 'map'; map: TurbopackMap } | TurbopackRefusal {
  return orRefusal(() => {
    const written: unknown = JSON.parse(mapText)
    if (typeof written !== 'object' || written === null)
      throw REFUSALS.mapUnreadable('the source map is no object')
    const index: Record<string, unknown> = { ...written }
    if (Array.isArray(index.sources) && index.sources.length === 0)
      delete index.sources
    const { sections } = validateIndexedStructure(
      index,
      DEFAULT_SOURCE_MAP_LIMITS,
      REFUSALS,
    )
    return { kind: 'map', map: sections }
  })
}

/**
 * Takes the section that holds a place out of a chunk's map.
 *
 * Why it exists: the map of a chunk has a section for each of its modules, and the verifier reads flat maps. The rule is the one of indexed maps (ECMA-426): a section holds what follows its beginning up to the next one, and its column counts on its first line alone.
 * Called by {@link bundleOfTurbopackChunk}.
 * @param chunkMap - The map, from {@link turbopackMapOf}.
 * @param place - The paused place, zero-based.
 * @returns The section, or the reason why there is none.
 * @example
 * // sections at (10,0) and (10,40)
 * turbopackMapSectionAt(chunkMap, { line: 10, column: 39 }) // => the first one
 * turbopackMapSectionAt(chunkMap, { line: 10, column: 40 }) // => the second one
 */
export function turbopackMapSectionAt(
  chunkMap: TurbopackMap,
  place: GeneratedPlace,
): { kind: 'section'; section: TurbopackMapSection } | TurbopackRefusal {
  const section = chunkMap.findLast((candidate) => beginsBy(candidate, place))
  // A section without a source ends the one before it: Turbopack's own code follows.
  if (!section || section.map.sources.length === 0)
    return refusedPause('place-unmapped', 'No section maps the place')
  return orRefusal(() => ({
    kind: 'section',
    section: {
      start: section.offset,
      map: flattenIndexedSourceMap(
        { version: 3, sections: [section] },
        DEFAULT_SOURCE_MAP_LIMITS,
        REFUSALS,
      ),
    },
  }))
}
