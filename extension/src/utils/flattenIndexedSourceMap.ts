import { z } from 'zod'

import {
  SOURCE_MAP_NAMED_SEGMENT_FIELDS,
  SOURCE_MAP_SOURCE_SEGMENT_FIELDS,
  SOURCE_MAP_UNMAPPED_SEGMENT_FIELDS,
  SOURCE_MAP_VLQ_CONTINUATION_MASK,
  SOURCE_MAP_VLQ_SHIFT_BITS,
  SOURCE_MAP_VLQ_SIGN_DIVISOR,
  SOURCE_MAP_VLQ_VALUE_MASK,
} from '../constants'
import type { ZeroBasedColumn, ZeroBasedLine } from '../domainTypes'
import type { SingleBundleProfile } from '../singleBundleProfile'
import {
  SOURCE_MAP_LIMIT_FIELD,
  type SourceMapLimitName,
  type SourceMapLimits,
} from '../sourceMapLimits'

import type { servedMapSchema } from './readViteServedModule'

/** Flat version 3 source map accepted by the single-bundle seal and verifier. */
export type FlatServedMap = z.infer<typeof servedMapSchema>

/** Refusal factories needed while validating and flattening an indexed source map. */
export type FlattenRefusals = Pick<
  SingleBundleProfile['refusals'],
  'mapLimit' | 'mapUnreadable'
>

/** ECMA-426 §6.1 signed 32-bit integer minimum and maximum for VLQ values and coordinates. */
const INT32_MIN = -2_147_483_648
const INT32_MAX = 2_147_483_647
const UINT32_MAX = 4_294_967_295
const VLQ_MAX_SHIFT = 35
const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Precomputed ASCII -> 6-bit Base64 digit lookup (`-1` for invalid characters). */
const BASE64_DECODE = (() => {
  const table = new Int8Array(128).fill(-1)
  for (let index = 0; index < BASE64_CHARS.length; index++)
    table[BASE64_CHARS.charCodeAt(index)] = index
  return table
})()

/** One child version 3 map inside an ECMA-426 Section 5 indexed source map; permits empty prelude sections and strips Metro extension metadata. */
const childSectionMapSchema = z.object({
  version: z.literal(3),
  file: z.string().optional(),
  sources: z.array(z.string()),
  sourcesContent: z.array(z.string().nullable()).optional(),
  names: z.array(z.string()).default([]),
  mappings: z.string(),
  sourceRoot: z.literal('').optional(),
})

/** One section entry inside an ECMA-426 Section 5 indexed source map. */
const indexedSectionSchema = z.object({
  offset: z.object({
    line: z.number().int().min(0).max(INT32_MAX),
    column: z.number().int().min(0).max(INT32_MAX),
  }),
  url: z.undefined().optional(),
  map: childSectionMapSchema,
})

/** Top-level ECMA-426 Section 5 indexed source map schema. */
const indexedSourceMapSchema = z.object({
  version: z.literal(3),
  file: z.string().optional(),
  sections: z.array(indexedSectionSchema).min(1),
})

/** One section of an indexed source map: where it begins in the script, and its flat map, which counts from there. */
export type IndexedSection = z.infer<typeof indexedSectionSchema>

/** Cumulative input and output accounting shared across all sections of one flattening pass. */
interface FlattenCounters {
  inputScannedChars: number
  inputSegments: number
  inputGeneratedLines: number
  outputChars: number
  outputSegments: number
  /** Conservative lower bound on serialized `sources` + `sourcesContent` + `names` JSON bytes. */
  estimatedTableBytes: number
}

/** Running flat-map encoder state carried continuously across every section. */
interface FlattenOutputState {
  chunks: string[]
  generatedLine: ZeroBasedLine
  generatedColumn: ZeroBasedColumn
  hasSegmentOnLine: boolean
  /** True when the last emitted segment on `generatedLine` carried an original mapping. */
  lineIsMapped: boolean
  /** Monotonic inclusive minimum `(line, column)` allowed for the next section's start offset. */
  minNextLine: number
  minNextColumn: number
  sourceIndex: number
  originalLine: ZeroBasedLine
  originalColumn: ZeroBasedColumn
  nameIndex: number
  totalOriginalMappings: number
}

/** Per-section input decoder state, reset at the start of every section per ECMA-426 §5. */
interface SectionInputState {
  localLine: number
  localColumn: number
  sourceIndex: number
  originalLine: ZeroBasedLine
  originalColumn: ZeroBasedColumn
  nameIndex: number
  /** Whether a segment has already been decoded in this section (used to check local `(0, 0)`). */
  sawFirstSegment: boolean
  /** Whether this section needs a 1-field unmapped guard at `offset.column` if it has no local `(0, 0)` segment. */
  needsBoundaryUnmappedGuard: boolean
}

/**
 * Throws the adapter's typed `mapLimit` refusal for the given limit name.
 * Called whenever aggregate input scanning or flattened output accounting exceeds a configured bound.
 *
 * @param refusals - Adapter refusal factories.
 * @param limits - Active source-map size limits.
 * @param name - Limit that was exceeded.
 */
function throwMapLimit(
  refusals: FlattenRefusals,
  limits: SourceMapLimits,
  name: SourceMapLimitName,
): never {
  throw refusals.mapLimit(name, limits[SOURCE_MAP_LIMIT_FIELD[name]])
}

/**
 * Reports whether an unknown parsed JSON value carries a top-level `sections` key, distinguishing ECMA-426 indexed maps from flat version 3 maps before schema parsing.
 * Called by {@link parseServedMap} in `readSingleServedBundle.ts`.
 *
 * @param parsed - Value returned by `JSON.parse`.
 * @returns `true` when `parsed` is a plain non-array object with a `sections` property.
 * @example
 * ```ts
 * isIndexedSourceMapObject({ version: 3, sections: [] }) // => true
 * isIndexedSourceMapObject({ version: 3, sources: ['a'], mappings: 'AAAA' }) // => false
 * ```
 */
export function isIndexedSourceMapObject(
  parsed: unknown,
): parsed is Record<string, unknown> {
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    Object.hasOwn(parsed, 'sections')
  )
}

/**
 * Encodes one signed 32-bit integer delta as Base64 VLQ per ECMA-426 §6.1.
 * Called by {@link emitUnmappedSegment} and {@link emitMappedSegment} for every field of each flattened output segment.
 *
 * @param value - Signed 32-bit integer delta (`[-2147483648, 2147483647]`).
 * @param refusals - Adapter refusal factories for out-of-range deltas.
 * @returns Base64 VLQ string.
 * @throws The adapter's `mapUnreadable` refusal when `value` lies outside the 32-bit signed integer range.
 * @example
 * ```ts
 * encodeVlq(0, refusals) // => 'A'
 * encodeVlq(5, refusals) // => 'K'
 * ```
 */
function encodeVlq(value: number, refusals: FlattenRefusals): string {
  if (!Number.isSafeInteger(value) || value < INT32_MIN || value > INT32_MAX)
    throw refusals.mapUnreadable(
      'the indexed source map delta exceeds 32-bit VLQ range',
    )
  // Per ECMA-426 §6.1, -2147483648 encodes as unsigned 1 (negative zero bit pattern).
  let vlq = value === INT32_MIN ? 1 : value < 0 ? -value * 2 + 1 : value * 2
  let result = ''
  do {
    let digit = vlq & SOURCE_MAP_VLQ_VALUE_MASK
    vlq = Math.floor(vlq / 32)
    if (vlq > 0) digit |= SOURCE_MAP_VLQ_CONTINUATION_MASK
    result += BASE64_CHARS[digit]!
  } while (vlq > 0)
  return result
}

/**
 * Converts one finished unsigned 32-bit VLQ value into its signed 32-bit integer value per ECMA-426 §6.1.
 * Called by {@link decodeVlqSegment} at the final digit of each VLQ field.
 *
 * @param encoded - Unsigned 32-bit VLQ integer.
 * @param refusals - Adapter refusal factories.
 * @returns Signed 32-bit integer (`[-2147483648, 2147483647]`).
 */
function toSignedVlq32(encoded: number, refusals: FlattenRefusals): number {
  const isNegative = (encoded & 1) === 1
  const magnitude = Math.floor(encoded / 2)
  // ECMA-426 §6.1 maps negative-zero bit pattern (encoded === 1) to INT32_MIN.
  const signed =
    isNegative && magnitude === 0
      ? INT32_MIN
      : isNegative
        ? -magnitude
        : magnitude
  if (signed < INT32_MIN || signed > INT32_MAX)
    throw refusals.mapUnreadable(
      'the indexed source map contains a VLQ value outside 32-bit signed range',
    )
  return signed
}

/**
 * Decodes one Base64 ASCII character code into its 6-bit digit value (`0..63`), throwing on invalid digits.
 * Called by {@link decodeVlqSegment}.
 *
 * @param code - UTF-16 character code from `mappings.charCodeAt`.
 * @param refusals - Adapter refusal factories.
 * @returns Digit in `0..63`.
 */
function readBase64Digit(code: number, refusals: FlattenRefusals): number {
  const digit = code < 128 ? BASE64_DECODE[code]! : -1
  if (digit < 0)
    throw refusals.mapUnreadable(
      'the indexed source map contains an invalid VLQ digit',
    )
  return digit
}

/** Reports whether a decoded VLQ segment field count is 1 (unmapped), 4 (source), or 5 (named). */
function isValidSegmentFieldCount(count: number): boolean {
  return (
    count === SOURCE_MAP_UNMAPPED_SEGMENT_FIELDS ||
    count === SOURCE_MAP_SOURCE_SEGMENT_FIELDS ||
    count === SOURCE_MAP_NAMED_SEGMENT_FIELDS
  )
}

/**
 * Decodes one VLQ integer starting at `cursor` inside `mappings[cursor..end)` and returns its signed 32-bit value and next cursor.
 * Called by {@link decodeVlqSegment}.
 */
function decodeOneVlqField(
  mappings: string,
  start: number,
  end: number,
  refusals: FlattenRefusals,
): { value: number; nextIndex: number } {
  let encoded = 0
  let shift = 0
  for (let index = start; index < end; index++) {
    const digit = readBase64Digit(mappings.charCodeAt(index), refusals)
    if (shift >= VLQ_MAX_SHIFT)
      throw refusals.mapUnreadable(
        'the indexed source map contains an oversized VLQ field',
      )
    encoded +=
      (digit & SOURCE_MAP_VLQ_VALUE_MASK) * SOURCE_MAP_VLQ_SIGN_DIVISOR ** shift
    if (!Number.isSafeInteger(encoded) || encoded > UINT32_MAX)
      throw refusals.mapUnreadable(
        'the indexed source map contains a VLQ field outside 32-bit bounds',
      )
    if ((digit & SOURCE_MAP_VLQ_CONTINUATION_MASK) === 0)
      return { value: toSignedVlq32(encoded, refusals), nextIndex: index + 1 }
    shift += SOURCE_MAP_VLQ_SHIFT_BITS
  }
  throw refusals.mapUnreadable(
    'the indexed source map contains a malformed VLQ segment',
  )
}

/**
 * Decodes one non-empty Base64 VLQ segment into 1, 4, or 5 signed 32-bit integer deltas per ECMA-426 §6.1.
 * Called by {@link processSectionSegment} for every non-empty segment in each child map.
 *
 * @param mappings - Child map's `mappings` string.
 * @param start - Inclusive start offset of the segment.
 * @param end - Exclusive end offset of the segment.
 * @param refusals - Adapter refusal factories.
 * @returns Array of 1, 4, or 5 signed 32-bit integer deltas.
 * @throws The adapter's `mapUnreadable` refusal for invalid Base64 digits, truncated fields, 32-bit overflow, or unsupported field counts.
 * @example
 * ```ts
 * decodeVlqSegment('AAAA', 0, 4, refusals) // => [0, 0, 0, 0]
 * ```
 */
function decodeVlqSegment(
  mappings: string,
  start: number,
  end: number,
  refusals: FlattenRefusals,
): number[] {
  const fields: number[] = []
  let cursor = start
  while (cursor < end) {
    const decoded = decodeOneVlqField(mappings, cursor, end, refusals)
    fields.push(decoded.value)
    cursor = decoded.nextIndex
  }
  if (!isValidSegmentFieldCount(fields.length))
    throw refusals.mapUnreadable(
      'the indexed source map contains a malformed VLQ segment',
    )
  return fields
}

/**
 * Advances the flattened output stream to `targetLine` by emitting `;` delimiters after checking line, segment, character, and streaming `map-bytes` limits.
 * Called before emitting a boundary unmapped guard or any section segment on a later generated line.
 *
 * @param targetLine - Zero-based absolute generated line to advance to.
 * @param out - Mutable flattened output state.
 * @param counters - Shared aggregate input/output counters.
 * @param limits - Active source-map size limits.
 * @param refusals - Adapter refusal factories.
 */
function advanceOutputToLine(
  targetLine: number,
  out: FlattenOutputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  if (targetLine + 1 > limits.mappedGeneratedLines)
    throwMapLimit(refusals, limits, 'mapped-generated-lines')
  const deltaLines = targetLine - out.generatedLine
  if (deltaLines <= 0) return
  // Empty lines between delimiters count as empty segments in walkSourceMapSegments.
  const emptySegments = deltaLines - (out.hasSegmentOnLine ? 1 : 0)
  if (counters.outputSegments + emptySegments > limits.mappedSegments)
    throwMapLimit(refusals, limits, 'mapped-position-segments')
  if (counters.outputChars + deltaLines > limits.mappedScannedChars)
    throwMapLimit(refusals, limits, 'mapped-scanned-chars')
  if (
    counters.estimatedTableBytes + counters.outputChars + deltaLines >
    limits.mapBytes
  )
    throwMapLimit(refusals, limits, 'map-bytes')
  out.chunks.push(';'.repeat(deltaLines))
  counters.outputSegments += emptySegments
  counters.outputChars += deltaLines
  out.generatedLine = targetLine
  out.generatedColumn = 0
  out.hasSegmentOnLine = false
  out.lineIsMapped = false
}

/** Advances the monotonic exclusive overlap watermark to at least `(line, column)`. */
function advanceMinNextPosition(
  out: FlattenOutputState,
  line: ZeroBasedLine,
  column: ZeroBasedColumn,
): void {
  if (line > out.minNextLine) {
    out.minNextLine = line
    out.minNextColumn = column
  } else if (line === out.minNextLine && column > out.minNextColumn) {
    out.minNextColumn = column
  }
}

/**
 * Appends one already-encoded VLQ segment onto the current generated line after checking output segment, character, and streaming `map-bytes` limits.
 * Called by {@link emitUnmappedSegment} and {@link emitMappedSegment}.
 *
 * @param encoded - Encoded Base64 VLQ segment text.
 * @param absColumn - Zero-based absolute generated column of this segment.
 * @param isMapped - Whether this segment carries an original source mapping.
 * @param out - Mutable flattened output state.
 * @param counters - Shared aggregate input/output counters.
 * @param limits - Active source-map size limits.
 * @param refusals - Adapter refusal factories.
 * @param advanceExclusiveColumn - Whether this segment occupies column `absColumn` (`true` for real segments, `false` for synthetic empty-section boundary guards).
 */
function appendOutputSegment(
  encoded: string,
  absColumn: number,
  isMapped: boolean,
  out: FlattenOutputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
  advanceExclusiveColumn = true,
): void {
  const separatorLength = out.hasSegmentOnLine ? 1 : 0
  if (counters.outputSegments + 1 > limits.mappedSegments)
    throwMapLimit(refusals, limits, 'mapped-position-segments')
  if (
    counters.outputChars + separatorLength + encoded.length >
    limits.mappedScannedChars
  )
    throwMapLimit(refusals, limits, 'mapped-scanned-chars')
  if (
    counters.estimatedTableBytes +
      counters.outputChars +
      separatorLength +
      encoded.length >
    limits.mapBytes
  )
    throwMapLimit(refusals, limits, 'map-bytes')
  if (out.hasSegmentOnLine) out.chunks.push(',')
  out.chunks.push(encoded)
  counters.outputSegments += 1
  counters.outputChars += separatorLength + encoded.length
  out.generatedColumn = absColumn
  out.hasSegmentOnLine = true
  out.lineIsMapped = isMapped
  advanceMinNextPosition(
    out,
    out.generatedLine,
    advanceExclusiveColumn ? absColumn + 1 : absColumn,
  )
}

/**
 * Emits a 1-field unmapped VLQ segment at `(absLine, absColumn)` so unmapped gaps never inherit an earlier mapping on the same generated line.
 * Called for preserved 1-field segments and at same-line section boundaries lacking a local `(0, 0)` segment.
 *
 * @param absLine - Zero-based absolute generated line.
 * @param absColumn - Zero-based absolute generated column.
 * @param out - Mutable flattened output state.
 * @param counters - Shared aggregate input/output counters.
 * @param limits - Active source-map size limits.
 * @param refusals - Adapter refusal factories.
 * @param advanceExclusiveColumn - Whether this segment occupies column `absColumn` (`true` for real segments, `false` for synthetic empty-section boundary guards).
 */
function emitUnmappedSegment(
  absLine: number,
  absColumn: number,
  out: FlattenOutputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
  advanceExclusiveColumn = true,
): void {
  advanceOutputToLine(absLine, out, counters, limits, refusals)
  const encoded = encodeVlq(absColumn - out.generatedColumn, refusals)
  appendOutputSegment(
    encoded,
    absColumn,
    false,
    out,
    counters,
    limits,
    refusals,
    advanceExclusiveColumn,
  )
}

/**
 * Emits a 4-field or 5-field mapped VLQ segment at `(absLine, absColumn)`, updating continuous flat output `(sourceIndex, originalLine, originalColumn, nameIndex)`.
 * Called by {@link processSectionSegment} for every mapped segment.
 *
 * @param absLine - Zero-based absolute generated line.
 * @param absColumn - Zero-based absolute generated column.
 * @param globalSourceIndex - Zero-based source index in the flattened `sources` array.
 * @param originalLine - Zero-based original source line.
 * @param originalColumn - Zero-based original source column.
 * @param globalNameIndex - Optional zero-based name index in the flattened `names` array (only for 5-field segments).
 * @param out - Mutable flattened output state.
 * @param counters - Shared aggregate input/output counters.
 * @param limits - Active source-map size limits.
 * @param refusals - Adapter refusal factories.
 */
function emitMappedSegment(
  absLine: number,
  absColumn: number,
  globalSourceIndex: number,
  originalLine: ZeroBasedLine,
  originalColumn: ZeroBasedColumn,
  globalNameIndex: number | undefined,
  out: FlattenOutputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  advanceOutputToLine(absLine, out, counters, limits, refusals)
  let encoded =
    encodeVlq(absColumn - out.generatedColumn, refusals) +
    encodeVlq(globalSourceIndex - out.sourceIndex, refusals) +
    encodeVlq(originalLine - out.originalLine, refusals) +
    encodeVlq(originalColumn - out.originalColumn, refusals)
  if (globalNameIndex !== undefined) {
    encoded += encodeVlq(globalNameIndex - out.nameIndex, refusals)
    out.nameIndex = globalNameIndex
  }
  out.sourceIndex = globalSourceIndex
  out.originalLine = originalLine
  out.originalColumn = originalColumn
  out.totalOriginalMappings += 1
  appendOutputSegment(encoded, absColumn, true, out, counters, limits, refusals)
}

/** Top-level flat-map keys forbidden alongside `sections` in an ECMA-426 indexed source map. */
const FLAT_ONLY_KEYS = [
  'mappings',
  'sources',
  'sourcesContent',
  'names',
  'sourceRoot',
] as const

/**
 * Reports whether an unknown candidate section contains a nested `sections` map.
 * Called by {@link validateIndexedStructure}.
 */
function hasNestedSections(candidate: unknown): boolean {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    Object.hasOwn(candidate, 'map') &&
    typeof (candidate as { map?: unknown }).map === 'object' &&
    (candidate as { map?: unknown }).map !== null &&
    Object.hasOwn((candidate as { map: object }).map, 'sections')
  )
}

/**
 * Validates that every section's `sourcesContent` does not outnumber `sources` and that section offsets never decrease.
 * Called by {@link validateIndexedStructure}.
 */
function validateSectionList(
  sections: readonly IndexedSection[],
  refusals: FlattenRefusals,
): void {
  let prevLine = -1
  let prevColumn = -1
  for (const section of sections) {
    if (
      section.map.sourcesContent !== undefined &&
      section.map.sourcesContent.length > section.map.sources.length
    )
      throw refusals.mapUnreadable(
        'the indexed source map section has more sourcesContent entries than sources',
      )
    const { line, column } = section.offset
    if (line < prevLine || (line === prevLine && column < prevColumn))
      throw refusals.mapUnreadable(
        'the indexed source map sections are not ordered by offset',
      )
    prevLine = line
    prevColumn = column
  }
}

/**
 * Validates top-level and per-section structural constraints of a raw indexed source map before flattening.
 * Rejects mixed flat+indexed objects, nested `sections`, external `url` references, non-empty `sourceRoot`, excess `sourcesContent`, and decreasing section offsets.
 * Called by {@link flattenIndexedSourceMap}, and by {@link turbopackMapSectionAt} before it takes one section out.
 *
 * @param raw - Parsed JSON object with a top-level `sections` property.
 * @param refusals - Adapter refusal factories.
 * @returns Validated indexed source map.
 */
export function validateIndexedStructure(
  raw: Record<string, unknown>,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): z.infer<typeof indexedSourceMapSchema> {
  if (FLAT_ONLY_KEYS.some((key) => Object.hasOwn(raw, key)))
    throw refusals.mapUnreadable(
      'the indexed source map mixes top-level sections with flat map fields',
    )
  // Every section consumes at least one scanned segment; bound raw section count before schema parsing.
  if (
    Array.isArray(raw.sections) &&
    raw.sections.length > limits.mappedSegments
  )
    throwMapLimit(refusals, limits, 'mapped-position-segments')
  if (Array.isArray(raw.sections) && raw.sections.some(hasNestedSections))
    throw refusals.mapUnreadable(
      'the indexed source map contains nested sections',
    )
  const parsed = indexedSourceMapSchema.safeParse(raw)
  if (!parsed.success)
    throw refusals.mapUnreadable(
      'the source map is not a valid version 3 indexed map',
    )
  validateSectionList(parsed.data.sections, refusals)
  return parsed.data
}

/**
 * Checks that a section's starting offset does not overlap previously emitted segments or terminated lines and fits within generated-line limits.
 * Called by {@link flattenSection} before decoding the section's `mappings`.
 *
 * @param section - Current indexed section.
 * @param out - Mutable flattened output state.
 * @param limits - Active source-map size limits.
 * @param refusals - Adapter refusal factories.
 */
function assertSectionStartValid(
  section: IndexedSection,
  out: FlattenOutputState,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  const { line, column } = section.offset
  if (line + 1 > limits.mappedGeneratedLines)
    throwMapLimit(refusals, limits, 'mapped-generated-lines')
  if (
    line < out.minNextLine ||
    (line === out.minNextLine && column < out.minNextColumn)
  )
    throw refusals.mapUnreadable(
      'the indexed source map has overlapping sections',
    )
}

/** Reports whether `value` is a safe integer within `[0, maxExclusive - 1]`. */
function isInBounds(value: number, maxExclusive: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value < maxExclusive
}

/**
 * Advances and validates original source/line/column/name indices for a 4-field or 5-field segment.
 * Called by {@link processSectionSegment}.
 *
 * @param section - Current indexed section.
 * @param fields - Decoded 4-field or 5-field VLQ deltas.
 * @param sourceOffset - Starting index of this section's `sources` in the flattened array.
 * @param nameOffset - Starting index of this section's `names` in the flattened array.
 * @param input - Mutable per-section input decoder state.
 * @param refusals - Adapter refusal factories.
 * @returns Global source index and optional global name index.
 */
function advanceSectionOriginal(
  section: IndexedSection,
  fields: readonly number[],
  sourceOffset: number,
  nameOffset: number,
  input: SectionInputState,
  refusals: FlattenRefusals,
): { globalSourceIndex: number; globalNameIndex: number | undefined } {
  input.sourceIndex += fields[1]!
  input.originalLine += fields[2]!
  input.originalColumn += fields[3]!
  if (
    !isInBounds(input.sourceIndex, section.map.sources.length) ||
    !isInBounds(input.originalLine, INT32_MAX + 1) ||
    !isInBounds(input.originalColumn, INT32_MAX + 1)
  )
    throw refusals.mapUnreadable(
      'the indexed source map contains an invalid original position',
    )
  if (fields.length !== SOURCE_MAP_NAMED_SEGMENT_FIELDS)
    return {
      globalSourceIndex: sourceOffset + input.sourceIndex,
      globalNameIndex: undefined,
    }
  input.nameIndex += fields[4]!
  if (!isInBounds(input.nameIndex, section.map.names.length))
    throw refusals.mapUnreadable(
      'the indexed source map contains an invalid name index',
    )
  return {
    globalSourceIndex: sourceOffset + input.sourceIndex,
    globalNameIndex: nameOffset + input.nameIndex,
  }
}

/**
 * Emits a 1-field unmapped guard at `section.offset` when the section's first segment does not start at local `(0, 0)` on an already-mapped generated line.
 * Called by {@link processSectionSegment}.
 */
function maybeEmitBoundaryGuard(
  section: IndexedSection,
  input: SectionInputState,
  out: FlattenOutputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  if (input.sawFirstSegment) return
  input.sawFirstSegment = true
  if (
    !input.needsBoundaryUnmappedGuard ||
    (input.localLine === 0 && input.localColumn === 0)
  )
    return
  emitUnmappedSegment(
    section.offset.line,
    section.offset.column,
    out,
    counters,
    limits,
    refusals,
  )
  input.needsBoundaryUnmappedGuard = false
}

/**
 * Decodes and emits one non-empty segment from a section's `mappings`, inserting a same-line unmapped boundary guard first when required.
 * Called by {@link flattenSection} at every non-empty segment delimiter.
 *
 * @param section - Current indexed section.
 * @param segmentStart - Inclusive start index inside `section.map.mappings`.
 * @param segmentEnd - Exclusive end index inside `section.map.mappings`.
 * @param sourceOffset - Starting index of this section's `sources` in the flattened array.
 * @param nameOffset - Starting index of this section's `names` in the flattened array.
 * @param input - Reset per-section input decoder state.
 * @param out - Continuous flattened output state.
 * @param counters - Shared aggregate input/output counters.
 * @param limits - Active source-map size limits.
 * @param refusals - Adapter refusal factories.
 */
function processSectionSegment(
  section: IndexedSection,
  segmentStart: number,
  segmentEnd: number,
  sourceOffset: number,
  nameOffset: number,
  input: SectionInputState,
  out: FlattenOutputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  const fields = decodeVlqSegment(
    section.map.mappings,
    segmentStart,
    segmentEnd,
    refusals,
  )
  if (fields[0]! < 0)
    throw refusals.mapUnreadable(
      'the indexed source map contains out-of-order generated columns',
    )
  input.localColumn += fields[0]!
  if (!isInBounds(input.localColumn, INT32_MAX + 1))
    throw refusals.mapUnreadable(
      'the indexed source map contains an invalid generated column',
    )
  const absLine = section.offset.line + input.localLine
  // Per ECMA-426 §5, offset.column shifts only local generated line 0.
  const absColumn =
    input.localLine === 0
      ? section.offset.column + input.localColumn
      : input.localColumn
  if (absLine > INT32_MAX || absColumn > INT32_MAX)
    throw refusals.mapUnreadable(
      'the indexed source map shifted position exceeds 32-bit range',
    )
  maybeEmitBoundaryGuard(section, input, out, counters, limits, refusals)
  if (fields.length === SOURCE_MAP_UNMAPPED_SEGMENT_FIELDS) {
    emitUnmappedSegment(absLine, absColumn, out, counters, limits, refusals)
    return
  }
  const { globalSourceIndex, globalNameIndex } = advanceSectionOriginal(
    section,
    fields,
    sourceOffset,
    nameOffset,
    input,
    refusals,
  )
  emitMappedSegment(
    absLine,
    absColumn,
    globalSourceIndex,
    input.originalLine,
    input.originalColumn,
    globalNameIndex,
    out,
    counters,
    limits,
    refusals,
  )
}

/**
 * Advances section-local generated line state on a `;` delimiter while enforcing aggregate and shifted line limits.
 * Called by {@link handleSectionDelimiter}.
 */
function advanceSectionLine(
  section: IndexedSection,
  input: SectionInputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  if (++counters.inputGeneratedLines > limits.mappedGeneratedLines)
    throwMapLimit(refusals, limits, 'mapped-generated-lines')
  input.localLine += 1
  input.localColumn = 0
  if (section.offset.line + input.localLine + 1 > limits.mappedGeneratedLines)
    throwMapLimit(refusals, limits, 'mapped-generated-lines')
}

/**
 * Processes one delimiter (`,`, `;`, or end-of-string) inside a section's `mappings`, enforcing input segment bounds and advancing local lines on `;`.
 * Called by {@link flattenSection}.
 */
function handleSectionDelimiter(
  ch: string | undefined,
  section: IndexedSection,
  segmentStart: number,
  cursor: number,
  sourceOffset: number,
  nameOffset: number,
  input: SectionInputState,
  out: FlattenOutputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  if (++counters.inputSegments > limits.mappedSegments)
    throwMapLimit(refusals, limits, 'mapped-position-segments')
  if (cursor > segmentStart)
    processSectionSegment(
      section,
      segmentStart,
      cursor,
      sourceOffset,
      nameOffset,
      input,
      out,
      counters,
      limits,
      refusals,
    )
  if (ch === ';') advanceSectionLine(section, input, counters, limits, refusals)
}

/** Reports whether `cursor` stands on a `,`, `;`, or end-of-string delimiter of `mappings`. */
function isMappingDelimiter(mappings: string, cursor: number): boolean {
  if (cursor >= mappings.length) return true
  const ch = mappings[cursor]
  return ch === ',' || ch === ';'
}

/**
 * Walks one section's `mappings` string under aggregate input and output bounds, resetting input VLQ state while feeding continuous flattened output.
 * Called by {@link flattenIndexedSourceMap} once per section in offset order.
 *
 * @param section - Validated section to flatten.
 * @param sourceOffset - Starting index of this section's `sources` in the flattened array.
 * @param nameOffset - Starting index of this section's `names` in the flattened array.
 * @param out - Continuous flattened output state.
 * @param counters - Shared aggregate input/output counters.
 * @param limits - Active source-map size limits.
 * @param refusals - Adapter refusal factories.
 */
function flattenSection(
  section: IndexedSection,
  sourceOffset: number,
  nameOffset: number,
  out: FlattenOutputState,
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  assertSectionStartValid(section, out, limits, refusals)
  const mappings = section.map.mappings
  if (counters.inputScannedChars + mappings.length > limits.mappedScannedChars)
    throwMapLimit(refusals, limits, 'mapped-scanned-chars')
  counters.inputScannedChars += mappings.length
  const input: SectionInputState = {
    localLine: 0,
    localColumn: 0,
    sourceIndex: 0,
    originalLine: 0,
    originalColumn: 0,
    nameIndex: 0,
    sawFirstSegment: false,
    needsBoundaryUnmappedGuard:
      out.lineIsMapped && section.offset.line === out.generatedLine,
  }
  let segmentStart = 0
  for (let cursor = 0; cursor <= mappings.length; cursor++) {
    if (!isMappingDelimiter(mappings, cursor)) continue
    handleSectionDelimiter(
      mappings[cursor],
      section,
      segmentStart,
      cursor,
      sourceOffset,
      nameOffset,
      input,
      out,
      counters,
      limits,
      refusals,
    )
    segmentStart = cursor + 1
  }
  // An empty section starting on an already-mapped generated line still needs an unmapped guard so its columns never inherit the previous section's mapping, without blocking a subsequent section that starts at the same offset.
  if (!input.sawFirstSegment && input.needsBoundaryUnmappedGuard)
    emitUnmappedSegment(
      section.offset.line,
      section.offset.column,
      out,
      counters,
      limits,
      refusals,
      false,
    )
  // Trailing or empty `;` delimiters advance the section's exclusive generated line span.
  if (input.localLine > 0)
    advanceMinNextPosition(out, section.offset.line + input.localLine, 0)
}

/**
 * Appends one section's `sources`, null-padded `sourcesContent`, and `names` into the flattened tables while enforcing a lower-bound serialized byte check before `JSON.stringify`.
 * Called by {@link flattenIndexedSourceMap}.
 */
function appendSectionTables(
  section: IndexedSection,
  flatSources: string[],
  flatSourcesContent: Array<string | null>,
  flatNames: string[],
  counters: FlattenCounters,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): void {
  for (let index = 0; index < section.map.sources.length; index++) {
    const source = section.map.sources[index]!
    const content = section.map.sourcesContent?.[index] ?? null
    counters.estimatedTableBytes +=
      Buffer.byteLength(source) +
      2 +
      (content === null ? 4 : Buffer.byteLength(content) + 2)
    if (counters.estimatedTableBytes + counters.outputChars > limits.mapBytes)
      throwMapLimit(refusals, limits, 'map-bytes')
    flatSources.push(source)
    flatSourcesContent.push(content)
  }
  for (const name of section.map.names) {
    counters.estimatedTableBytes += Buffer.byteLength(name) + 2
    if (counters.estimatedTableBytes + counters.outputChars > limits.mapBytes)
      throwMapLimit(refusals, limits, 'map-bytes')
    flatNames.push(name)
  }
}

/**
 * Flattens an ECMA-426 Section 5 indexed source map (as Metro serves for Expo SDK 58 web bundles) into an equivalent flat version 3 source map under `limits`.
 *
 * Why it exists: Expo SDK 58's Metro emits indexed source maps (`{ version: 3, sections: [...] }`), whereas the single-bundle seal, verifier (`node:module` `SourceMap`), and segment walkers operate on flat version 3 source maps. Flattening once per compile inside {@link parseServedMap} keeps all downstream sealing, replay, and storage contracts unchanged while enforcing aggregate input and output bounds across the whole map.
 * Called by {@link parseServedMap} in `readSingleServedBundle.ts` only when `profile.allowIndexedMap === true`.
 *
 * @param raw - Parsed JSON object containing a top-level `sections` property.
 * @param limits - The size limits the flattened map keeps to ({@link DEFAULT_SOURCE_MAP_LIMITS}).
 * @param refusals - Adapter refusal factories (`mapLimit` and `mapUnreadable`).
 * @returns Equivalent flat version 3 source map validated against all limits (including serialized byte size).
 * @throws The adapter's `mapLimit` refusal when aggregate input scanning, flattened output size, or serialized byte length exceeds `limits`; `mapUnreadable` for malformed, overlapping, nested, external, or unmapped indexed maps.
 * @example
 * ```ts
 * const flat = flattenIndexedSourceMap(parsedIndexedMap, DEFAULT_SOURCE_MAP_LIMITS, profile.refusals)
 * ```
 */
export function flattenIndexedSourceMap(
  raw: Record<string, unknown>,
  limits: SourceMapLimits,
  refusals: FlattenRefusals,
): FlatServedMap {
  const indexed = validateIndexedStructure(raw, limits, refusals)
  const flatSources: string[] = []
  const flatSourcesContent: Array<string | null> = []
  const flatNames: string[] = []
  const counters: FlattenCounters = {
    inputScannedChars: 0,
    inputSegments: 0,
    inputGeneratedLines: 1,
    outputChars: 0,
    outputSegments: 0,
    estimatedTableBytes: 0,
  }
  const out: FlattenOutputState = {
    chunks: [],
    generatedLine: 0,
    generatedColumn: 0,
    hasSegmentOnLine: false,
    lineIsMapped: false,
    minNextLine: 0,
    minNextColumn: 0,
    sourceIndex: 0,
    originalLine: 0,
    originalColumn: 0,
    nameIndex: 0,
    totalOriginalMappings: 0,
  }
  for (const section of indexed.sections) {
    const sourceOffset = flatSources.length
    const nameOffset = flatNames.length
    appendSectionTables(
      section,
      flatSources,
      flatSourcesContent,
      flatNames,
      counters,
      limits,
      refusals,
    )
    flattenSection(
      section,
      sourceOffset,
      nameOffset,
      out,
      counters,
      limits,
      refusals,
    )
  }
  if (flatSources.length === 0 || out.totalOriginalMappings === 0)
    throw refusals.mapUnreadable(
      'the indexed source map contains no original mappings',
    )
  // Node's `node:module` SourceMap inherits the prior original mapping when a 1-field unmapped segment is the final token of `mappings`; close it with `;` and charge the trailing empty segment that `walkSourceMapSegments` counts.
  if (out.hasSegmentOnLine && !out.lineIsMapped) {
    advanceOutputToLine(out.generatedLine + 1, out, counters, limits, refusals)
    if (++counters.outputSegments > limits.mappedSegments)
      throwMapLimit(refusals, limits, 'mapped-position-segments')
  }
  const flattened: FlatServedMap = {
    version: 3,
    ...(indexed.file === undefined ? {} : { file: indexed.file }),
    sources: flatSources,
    sourcesContent: flatSourcesContent,
    names: flatNames,
    mappings: out.chunks.join(''),
    sourceRoot: '',
  }
  // Bound serialized flat output bytes before the bundle cache retains the flattened map.
  if (Buffer.byteLength(JSON.stringify(flattened)) > limits.mapBytes)
    throwMapLimit(refusals, limits, 'map-bytes')
  return flattened
}
