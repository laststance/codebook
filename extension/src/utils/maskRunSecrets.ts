import {
  DEV_SERVER_STARTABLE_WITH,
  LARAVEL_STARTABLE_WITH,
  MAX_MASK_RESCAN_PASSES,
  REDACTION_MASK,
  REPOSITORY_INSPECTION_LIMIT,
} from '../constants'

/** One matched secret range `[start, end)` in the original unmasked text. */
interface SecretSpan {
  start: number
  end: number
}

/** Matches the address of one error's recovery, which every described error names in `docs`. */
const GENERATED_ERROR_ADDRESS = /^codebook:\/\/help\/errors\/[A-Z][A-Z0-9_]*$/

/** Matches a snapshot-scoped inspection reference such as `inspection:0`. */
const GENERATED_INSPECTION_REF = /^inspection:(0|[1-9]\d*)$/

/** Lists the non-empty secrets so empty strings never match every character boundary. */
function nonEmptySecrets(secrets: ReadonlySet<string>): string[] {
  return [...secrets].filter((secret) => secret.length > 0)
}

/** Collects all `[start, end)` intervals of literal {@link REDACTION_MASK} occurrences in `text`. */
export function findMaskTokenSpans(text: string): SecretSpan[] {
  const spans: SecretSpan[] = []
  let from = 0
  while (from <= text.length - REDACTION_MASK.length) {
    const start = text.indexOf(REDACTION_MASK, from)
    if (start < 0) break
    spans.push({ start, end: start + REDACTION_MASK.length })
    from = start + REDACTION_MASK.length
  }
  return spans
}

/** Says whether `[start, end)` is wholly covered by one sorted disjoint {@link REDACTION_MASK} token (binary search, O(log m)). */
export function isInsideMaskToken(
  start: number,
  end: number,
  tokens: readonly SecretSpan[],
): boolean {
  let low = 0
  let high = tokens.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const token = tokens[mid]!
    if (start >= token.start && end <= token.end) return true
    if (start < token.start) high = mid - 1
    else low = mid + 1
  }
  return false
}

/**
 * Advances `tokenCursor` past mask tokens ending at or before `start`, returning `undefined` if `[start, end)` lies wholly inside an existing `[masked]` token, or the union span covering any strictly overlapped `[masked]` tokens.
 */
function expandSpanWithOverlappedMaskTokens(
  start: number,
  end: number,
  maskTokens: readonly SecretSpan[],
  tokenCursor: number,
): { span: SecretSpan | undefined; nextCursor: number } {
  let cursor = tokenCursor
  while (cursor < maskTokens.length && maskTokens[cursor]!.end <= start)
    cursor += 1
  let spanStart = start
  let spanEnd = end
  let scan = cursor
  while (scan < maskTokens.length) {
    const token = maskTokens[scan]!
    if (token.start >= spanEnd) break
    if (start >= token.start && end <= token.end)
      return { span: undefined, nextCursor: cursor }
    if (token.start < spanStart) spanStart = token.start
    if (token.end > spanEnd) spanEnd = token.end
    scan += 1
  }
  return { span: { start: spanStart, end: spanEnd }, nextCursor: cursor }
}

/** Appends `span` to an already-sorted disjoint list, merging strictly overlapping ranges in place while keeping adjacent ranges separate. */
function appendMergedSpan(spans: SecretSpan[], span: SecretSpan): void {
  const previous = spans.at(-1)
  if (previous && span.start < previous.end)
    previous.end = Math.max(previous.end, span.end)
  else spans.push({ start: span.start, end: span.end })
}

/** Scans one secret left-to-right and merges strictly overlapping occurrences online so repetitive inputs allocate O(output spans) instead of O(matches). */
function collectMergedSpansForSecret(
  text: string,
  secret: string,
  maskTokens: readonly SecretSpan[],
): SecretSpan[] {
  const spans: SecretSpan[] = []
  let tokenCursor = 0
  let index = text.indexOf(secret)
  while (index !== -1) {
    const expanded = expandSpanWithOverlappedMaskTokens(
      index,
      index + secret.length,
      maskTokens,
      tokenCursor,
    )
    tokenCursor = expanded.nextCursor
    if (expanded.span) appendMergedSpan(spans, expanded.span)
    index = text.indexOf(secret, index + 1)
  }
  return spans
}

/** Merges two sorted disjoint span lists in linear O(M + N) time, unioning strictly overlapping ranges and keeping adjacent ranges separate. */
function mergeDisjointSpanLists(
  left: readonly SecretSpan[],
  right: readonly SecretSpan[],
): SecretSpan[] {
  if (left.length === 0) return [...right]
  if (right.length === 0) return [...left]
  const merged: SecretSpan[] = []
  let leftIndex = 0
  let rightIndex = 0
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftSpan = left[leftIndex]!
    const rightSpan = right[rightIndex]!
    const takeLeft =
      leftSpan.start < rightSpan.start ||
      (leftSpan.start === rightSpan.start && leftSpan.end >= rightSpan.end)
    if (takeLeft) {
      appendMergedSpan(merged, leftSpan)
      leftIndex += 1
    } else {
      appendMergedSpan(merged, rightSpan)
      rightIndex += 1
    }
  }
  while (leftIndex < left.length) appendMergedSpan(merged, left[leftIndex++]!)
  while (rightIndex < right.length)
    appendMergedSpan(merged, right[rightIndex++]!)
  return merged
}

/** Collects and merges every unmasked occurrence of every non-empty secret in `text` without materializing an unmerged span array. */
function collectMergedSecretSpans(
  text: string,
  secrets: readonly string[],
): SecretSpan[] {
  const maskTokens = findMaskTokenSpans(text)
  let merged: SecretSpan[] = []
  for (const secret of secrets) {
    const secretSpans = collectMergedSpansForSecret(text, secret, maskTokens)
    merged = mergeDisjointSpanLists(merged, secretSpans)
    if (
      merged.length === 1 &&
      merged[0]!.start === 0 &&
      merged[0]!.end === text.length
    )
      break
  }
  return merged
}

/** Says whether a string is a validated generated `inspection:<index>` reference within the declared inspection limit. */
function isGeneratedInspectionRef(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = GENERATED_INSPECTION_REF.exec(value)
  return Boolean(match && Number(match[1]) < REPOSITORY_INSPECTION_LIMIT)
}

/** Keys whose whole value is generated by Codebook and holds no learner text: a copy-ready continuation and a step's reference. */
const GENERATED_VALUE_KEYS: ReadonlySet<string> = new Set([
  'continueArguments',
  'reference',
])

/** Keys of generated identifiers: `id`, `key`, `hash`, `uri` and every camelCase key ending in one (`runId`, `sessionId`, `runUri`, `sourceHash`, `idempotencyKey`); anchored so colon-delimited inspection keys (`value:sessionId`) never qualify. */
const IDENTIFIER_KEY =
  /^(?:id|key|hash|uri|[a-z][A-Za-z0-9]*(?:Id|Ids|Key|Keys|Hash|Hashes|Uri|Uris))$/

/** Generated shapes of Codebook's own identifiers: hex segments (UUID, run id, `<uuid>_<uuid>` study id, 64-hex hash, `<session>:<generation>` snapshot id; the first segment at least 8 digits), a `codebook://` URI without a query (allowing `%3A` from percent-encoded `<participant>:<index>` snapshot ids), and a repository item (`repository/<book>/<node>`). */
const GENERATED_IDENTIFIER_SHAPES: readonly RegExp[] = [
  /^[0-9a-f]{8,}(?:[-_:][0-9a-f]+)*$/i,
  /^codebook:\/\/(?:[A-Za-z0-9._~/:#-]|%3[Aa])+$/,
  /^repository(?:\/[A-Za-z0-9._-]+){2}$/,
]

/**
 * Says whether a property holds an identifier Codebook may have generated, which keeps its bytes when learner secrets are masked, provided the value has a generated shape.
 *
 * Why it exists: a short secret (`true`, a PIN, `cafe`) also occurs inside a URI, an id or a hash, and masking there makes the answer unusable (`runUri`, `continueArguments`) or fails a saved study's checks. It is the one rule of which fields are identifiers; called by {@link maskRunSecretsDeep} for every property it walks. Only the name selects the candidates: {@link keepIdentifier} still masks a string under such a name that has no generated shape (an application value such as `redirectUri: 'https://x/?pw=<secret>'` or `resultKey: 'prefix-<secret>'`).
 * @param key - The property name.
 * @param value - The property value.
 * @returns `true` for a generated-value key, or an identifier key holding a string or an array of strings.
 * @example
 * isGeneratedIdentifier('runUri', 'codebook://runs/true-1') // => true
 */
function isGeneratedIdentifier(key: string, value: unknown): boolean {
  if (GENERATED_VALUE_KEYS.has(key)) return true
  if (!IDENTIFIER_KEY.test(key)) return false
  return (
    typeof value === 'string' ||
    (Array.isArray(value) && value.every((entry) => typeof entry === 'string'))
  )
}

/**
 * Keeps a Codebook-generated identifier's bytes, and masks every other string under an identifier-shaped key.
 *
 * Why it exists: `{ apiKey: '<secret>' }` and `{ redirectUri: 'https://x/?pw=<secret>' }` are application values under identifier-shaped keys; only a value with a generated shape ({@link GENERATED_IDENTIFIER_SHAPES}) that does not equal a secret keeps its bytes. Called by {@link maskRunSecretsDeep} for each identifier property.
 * @param value - A string, an array of strings, or a generated-value object under an identifier key.
 * @param secrets - The run-scoped secret values.
 * @returns A string that equals a secret or has no generated shape is masked like any text; other values unchanged.
 * @example
 * keepIdentifier(['0123abcd', 'hunter2'], new Set(['hunter2'])) // => ['0123abcd', '[masked]']
 */
function keepIdentifier(
  value: unknown,
  secrets: ReadonlySet<string>,
  active: readonly string[],
): unknown {
  if (typeof value === 'string') {
    if (secrets.has(value)) return REDACTION_MASK
    return GENERATED_IDENTIFIER_SHAPES.some((shape) => shape.test(value))
      ? value
      : maskRunSecretsWithActive(value, active)
  }
  if (Array.isArray(value))
    return value.map((entry) => keepIdentifier(entry, secrets, active))
  // A generated-value key holds an object that is kept whole.
  return value
}

/**
 * Puts the mask in place of the ranges that hold a secret, and looks again until none is left: a mask beside what stood there can read as another secret.
 *
 * Why it exists: a run that knows its secrets as they are ({@link maskRunSecrets}) and one that reads them in every form PHP writes ({@link PhpSecretFinder}) replace them alike.
 * @param text - Any text of a run.
 * @param rangesIn - Finds the secrets in a text, in order and none overlapping another; one inside a mask is passed over.
 * @returns The text with one mask for each range; the mask alone when secrets are still found after {@link MAX_MASK_RESCAN_PASSES} passes.
 * @example maskFoundRanges('pw hunter2', (text) => (text.endsWith('2') ? [{ start: 3, end: 10 }] : [])) // => 'pw [masked]'
 */
export function maskFoundRanges(
  text: string,
  rangesIn: (text: string) => readonly SecretSpan[],
): string {
  const foundIn = (shown: string): readonly SecretSpan[] => {
    const ranges = rangesIn(shown)
    if (ranges.length === 0) return ranges
    const tokens = findMaskTokenSpans(shown)
    return ranges.filter(
      ({ start, end }) => !isInsideMaskToken(start, end, tokens),
    )
  }
  let current = text
  for (let pass = 0; pass < MAX_MASK_RESCAN_PASSES; pass += 1) {
    const found = foundIn(current)
    if (found.length === 0) return current
    let cursor = 0
    let masked = ''
    for (const span of found) {
      masked += current.slice(cursor, span.start) + REDACTION_MASK
      cursor = span.end
    }
    const next = masked + current.slice(cursor)
    if (next === current) return current
    current = next
  }
  return foundIn(current).length === 0 ? current : REDACTION_MASK
}

/** Internal masker reusing an already-filtered non-empty secret list across recursive deep walks. */
function maskRunSecretsWithActive(
  text: string,
  active: readonly string[],
  furtherRangesIn: (text: string) => readonly SecretSpan[] = () => [],
): string {
  if (active.length === 0 || text.length === 0) return text
  return maskFoundRanges(text, (shown) =>
    mergeDisjointSpanLists(
      collectMergedSecretSpans(shown, active),
      furtherRangesIn(shown),
    ),
  )
}

/**
 * Replaces every exact occurrence of each run secret in a text by the redaction mask in one single interval-union pass.
 *
 * Why it exists: a value the learner typed through ask-learner has no recognizable shape, so a copy of it in a preview, an error message or a log can only be hidden by its value (ENG-4). Called by every serialization of a run (inspection values, debugger previews, errors, MCP results, saved studies) through {@link maskRunSecretsDeep}.
 * @param text - Any text that may hold a copy of a secret.
 * @param secrets - The run-scoped secret values; empty strings are ignored.
 * @param furtherRangesIn - Finds more to hide in the same text, in order and none overlapping another: what is left of a secret that was cut ({@link cutSecretRangesIn}).
 * @returns The text with overlapping secret spans merged into one `[masked]` token in a single order-independent pass.
 * @example
 * maskRunSecrets('failed for hunter2', new Set(['hunter2'])) // => 'failed for [masked]'
 */
export function maskRunSecrets(
  text: string,
  secrets: ReadonlySet<string>,
  furtherRangesIn?: (text: string) => readonly SecretSpan[],
): string {
  return maskRunSecretsWithActive(
    text,
    nonEmptySecrets(secrets),
    furtherRangesIn,
  )
}

/**
 * Masks the run secrets in every string of a JSON-like value.
 *
 * Why it exists: results, snapshots and saved records are nested objects and arrays; this walks them once. Keys are never masked (protocol keys such as `status` must survive a secret that equals one; runtime data is stored as values). A property that {@link isGeneratedIdentifier} names keeps its value.
 * @param value - A JSON-like value: string, number, boolean, null, array or plain object.
 * @param secrets - The run-scoped secret values; empty strings are ignored.
 * @param keep - Says for an object (not an array) whether it is returned as it is, unmasked: for a record whose text is bound by a hash (a sealed source), where masking would break the seal.
 * @returns A copy with each string value masked; non-string leaves are returned as they are.
 * @example
 * maskRunSecretsDeep({ items: ['a hunter2 b'] }, new Set(['hunter2'])) // => { items: ['a [masked] b'] }
 */
export function maskRunSecretsDeep<T>(
  value: T,
  secrets: ReadonlySet<string>,
  keep?: (record: object) => boolean,
): T {
  return maskValue(value, secrets, nonEmptySecrets(secrets), keep) as T
}

/** Masks an `ExplanationReceipt.valuePaths` array while keeping validated generated `inspection:<index>` slot aliases intact. */
function maskValuePathsEntry(
  entries: readonly unknown[],
  secrets: ReadonlySet<string>,
  active: readonly string[],
  keep: ((record: object) => boolean) | undefined,
): unknown[] {
  return entries.map((entry) =>
    isGeneratedInspectionRef(entry)
      ? entry
      : maskValue(entry, secrets, active, keep),
  )
}

/** Masks `unavailableValues` / `capturedFacts` entries while preserving generated `inspection:<index>` `path` slot aliases. */
function maskInspectionPathRecords(
  entries: readonly unknown[],
  secrets: ReadonlySet<string>,
  active: readonly string[],
  keep: ((record: object) => boolean) | undefined,
): unknown[] {
  return entries.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry))
      return maskValue(entry, secrets, active, keep)
    if (keep?.(entry)) return entry
    return Object.fromEntries(
      Object.entries(entry).map(([field, item]) => [
        field,
        field === 'path' && isGeneratedInspectionRef(item)
          ? item
          : isGeneratedIdentifier(field, item)
            ? keepIdentifier(item, secrets, active)
            : maskValue(item, secrets, active, keep),
      ]),
    )
  })
}

/** Says whether a member holds a text that only Codebook writes, whole: the address of an error's recovery, or the declaration or the adapter that starts an app. A secret like `code` or `command` is part of the word, never of what it tells. @example isOwnWord('startableWith', 'devServer.command') // => true */
function isOwnWord(key: string, entry: unknown): boolean {
  if (key === 'startableWith')
    return (
      entry === DEV_SERVER_STARTABLE_WITH || entry === LARAVEL_STARTABLE_WITH
    )
  return (
    key === 'docs' &&
    typeof entry === 'string' &&
    GENERATED_ERROR_ADDRESS.test(entry)
  )
}

/** Masks one object property value while preserving generated `inspection:<index>` refs and identifiers. */
function maskObjectEntry(
  key: string,
  entry: unknown,
  secrets: ReadonlySet<string>,
  active: readonly string[],
  keep: ((record: object) => boolean) | undefined,
): unknown {
  // Generated `inspection:<index>` tokens inside `valuePaths`, `unavailableValues[].path`, and `capturedFacts[].path` survive a secret like `inspection`.
  if (key === 'valuePaths' && Array.isArray(entry))
    return maskValuePathsEntry(entry, secrets, active, keep)
  if (
    (key === 'unavailableValues' || key === 'capturedFacts') &&
    Array.isArray(entry)
  )
    return maskInspectionPathRecords(entry, secrets, active, keep)
  if (isOwnWord(key, entry)) return entry
  // Generated identifiers keep their bytes; everything else is masked.
  return isGeneratedIdentifier(key, entry)
    ? keepIdentifier(entry, secrets, active)
    : maskValue(entry, secrets, active, keep)
}

function maskValue(
  value: unknown,
  secrets: ReadonlySet<string>,
  active: readonly string[],
  keep: ((record: object) => boolean) | undefined,
): unknown {
  if (typeof value === 'string')
    return active.length ? maskRunSecretsWithActive(value, active) : value
  if (Array.isArray(value))
    return value.map((entry) => maskValue(entry, secrets, active, keep))
  if (value === null || typeof value !== 'object' || keep?.(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      // Keys are never masked: Codebook's schemas fix them, and runtime data is stored as values and previews, not as keys.
      key,
      maskObjectEntry(key, entry, secrets, active, keep),
    ]),
  )
}
