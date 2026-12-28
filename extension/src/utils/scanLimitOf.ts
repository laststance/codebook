import {
  DEFAULT_SOURCE_MAP_LIMITS,
  type SourceMapLimitName,
} from '../sourceMapLimits'

/**
 * Names the scan limit a map walk that found nothing stopped at, by replaying the walk's three counters in its own order.
 *
 * Why it exists: {@link sourceMapMappedPositions} only says the scan was incomplete, and the `map-limit` refusal names the limit. Called by {@link sealSingleBundleStop} and {@link sealStaticPageScript}.
 * @param mappings - The map's `mappings` string.
 * @returns The first limit the walk of {@link walkSourceMapSegments} reaches.
 * @example scanLimitOf(';'.repeat(1_000_001)) // => 'mapped-generated-lines'
 */
export function scanLimitOf(mappings: string): SourceMapLimitName {
  const limits = DEFAULT_SOURCE_MAP_LIMITS
  let segmentsRead = 0
  let generatedLinesRead = 1
  for (let cursor = 0; cursor <= mappings.length; cursor++) {
    if (cursor === limits.mappedScannedChars && cursor < mappings.length)
      return 'mapped-scanned-chars'
    const delimiter = mappings[cursor]
    // A segment ends at a comma, a semicolon or the end of the map.
    if (cursor !== mappings.length && delimiter !== ',' && delimiter !== ';')
      continue
    if (++segmentsRead > limits.mappedSegments)
      return 'mapped-position-segments'
    if (delimiter === ';' && ++generatedLinesRead > limits.mappedGeneratedLines)
      return 'mapped-generated-lines'
  }
  return 'mapped-position-segments'
}
