import {
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  REPOSITORY_MAP_LIMIT_BYTES,
  REPOSITORY_MAPPED_POSITION_MAX_GENERATED_LINES,
  REPOSITORY_MAPPED_POSITION_MAX_SCANNED_CHARS,
  REPOSITORY_MAPPED_POSITION_SEGMENT_LIMIT,
} from './constants'

/**
 * The size limits a served script and its source map are read under.
 *
 * Why it exists: a script and its map are held in the memory of the extension host while a stop is sealed, and a scan of the map holds that process, so both are bounded. The bound is that process and not the application's build tool, so every adapter reads under the one set {@link DEFAULT_SOURCE_MAP_LIMITS}; a scan takes another set only in a test that wants to reach a limit with little data.
 */
export type SourceMapLimits = Readonly<{
  /** The most bytes the bundle's JavaScript may have. */
  bundleBytes: number
  /** The most bytes the source map (served, and again sealed) may have. */
  mapBytes: number
  /** The most generated lines a scan of the map's `mappings` begins. */
  mappedGeneratedLines: number
  /** The most segments a scan reads, empty ones included. */
  mappedSegments: number
  /** The most characters of `mappings` a scan reads. */
  mappedScannedChars: number
}>

/** Names a limit as a `map-limit` refusal's `details.limit` does. */
export type SourceMapLimitName =
  | 'map-bytes'
  | 'mapped-position-segments'
  | 'mapped-generated-lines'
  | 'mapped-scanned-chars'

/** The field of {@link SourceMapLimits} each {@link SourceMapLimitName} reads, so a refusal can name the value of the limit reached. */
export const SOURCE_MAP_LIMIT_FIELD = {
  'map-bytes': 'mapBytes',
  'mapped-position-segments': 'mappedSegments',
  'mapped-generated-lines': 'mappedGeneratedLines',
  'mapped-scanned-chars': 'mappedScannedChars',
} as const satisfies Record<SourceMapLimitName, keyof SourceMapLimits>

/** The one set of limits, the same for every adapter. */
export const DEFAULT_SOURCE_MAP_LIMITS: SourceMapLimits = Object.freeze({
  bundleBytes: REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  mapBytes: REPOSITORY_MAP_LIMIT_BYTES,
  mappedGeneratedLines: REPOSITORY_MAPPED_POSITION_MAX_GENERATED_LINES,
  mappedSegments: REPOSITORY_MAPPED_POSITION_SEGMENT_LIMIT,
  mappedScannedChars: REPOSITORY_MAPPED_POSITION_MAX_SCANNED_CHARS,
})
