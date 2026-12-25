import { StudyError } from '../errors'
import type { ResourceContent } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { jsonPageEndOf } from './jsonPageEndOf'

/** The instruction prose of a paged answer: one for a resource that fits its first page, one for each page of a longer one. */
type JsonPageReading = { whole: string; part: string }

/** Default instruction prose carried by every paged JSON resource envelope. */
export const JSON_PAGE_READING: JsonPageReading = {
  whole: 'Complete in this one page: parse content as JSON.',
  part: 'One page of several: a page alone is not complete evidence. Follow nextUri while something you need is missing. To parse the JSON, or to say that you read it all, concatenate content from all pages in order.',
}

/** Bounds selected evidence for resource readers without losing bytes or mixing revisions; callers supply freshly authorized content and optional secret-epoch binding for continuation cursors. @example readJsonPage('codebook://instance/item/inspection', { state: null }) */
export function readJsonPage(
  baseUri: string,
  value: unknown,
  page?: string,
  reading: JsonPageReading = JSON_PAGE_READING,
  cursorEpoch?: number,
): ResourceContent {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8'),
    contentHash = sha256(bytes),
    cursorHash =
      cursorEpoch !== undefined && cursorEpoch > 0
        ? sha256(`${contentHash}:${cursorEpoch}`)
        : contentHash
  const match =
    page === undefined
      ? undefined
      : /^pages\/([a-f0-9]{64})\/(0|[1-9]\d*)$/.exec(page)
  if (page !== undefined && !match)
    throw new StudyError('INVALID_REFERENCE', 'Use the returned page URI.')
  const offset = match ? Number(match[2]) : 0
  // Reject stale or partial-code-point cursors before exposing any selected content.
  if (match && match[1] !== cursorHash)
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      'Evidence changed between pages; rediscover the resource and restart reading.',
    )
  if (
    !Number.isSafeInteger(offset) ||
    offset >= bytes.length ||
    (bytes[offset]! & 0xc0) === 0x80
  )
    throw new StudyError(
      'INVALID_REFERENCE',
      'Page offset is outside the content or splits a UTF-8 character.',
    )
  const end = jsonPageEndOf(bytes, offset)
  return {
    uri: page ? `${baseUri}/${page}` : baseUri,
    mimeType: 'application/json',
    text: JSON.stringify({
      sourceUri: baseUri,
      contentHash,
      encoding: 'utf-8',
      offset,
      end,
      totalBytes: bytes.length,
      content: bytes.subarray(offset, end).toString('utf8'),
      complete: end === bytes.length,
      nextUri:
        end < bytes.length
          ? `${baseUri}/pages/${cursorHash}/${end}`
          : undefined,
      reading:
        offset === 0 && end === bytes.length ? reading.whole : reading.part,
    }),
  }
}
