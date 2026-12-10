import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { maskLearnerSecretData } from './maskLearnerSecretData'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import {
  assertSafeRoutingEnvelope,
  maskAllStringsInValue,
} from './projectResourceSecrets'
import { JSON_PAGE_READING_TEXT, readJsonPage } from './readJsonPage'

/** Optional pre-snapshotted masking controls for {@link readMaskedJsonPage}. */
interface MaskedJsonPageOptions {
  /** Secret snapshot captured before reading/projecting the payload so `maskedEpoch` covers the entire build. */
  secretSnapshot?: { epoch: number; secrets: ReadonlySet<string> }
  /** Set when the caller already finalized every string, scalar, and key in a single pass before calling {@link readMaskedJsonPage}. */
  alreadyMaskedPayload?: boolean
  /** Set on `/learning` to mask every string leaf (without exempting identifier-shaped keys inside `content`). */
  maskAllStrings?: boolean
}

/**
 * Pages a JSON resource after finalizing learner-secret masking in ONE single pass before slicing, so no page boundary can split a secret, the content hash covers the exact bytes the agent receives, `reading` prose is masked once without false positives, routing/pagination fields are checked independently, and `maskedEpoch` is bound for protocol handoff verification.
 *
 * Why it exists: masking each page's text after slicing misses a secret that straddles two pages, masks identifiers inside the page string, and hashes unmasked bytes (ENG-4), and re-scanning finalized prose trips when secrets include `'content'` or `'mask'`. Called by {@link readResource} and {@link readRecordingResource} for every paged JSON resource.
 * @param service - The service that knows the learner's secrets and monotonic secret epoch.
 * @param baseUri - The resource URI without a page suffix.
 * @param value - The structured value (or already single-pass-finalized payload when `options.alreadyMaskedPayload` is set).
 * @param page - The page suffix a previous answer returned.
 * @param options - Optional pre-captured secret snapshot and single-pass masking flags.
 * @returns The page, marked `masked: true` with `maskedEpoch` so the protocol layer verifies freshness without rewriting verified bytes.
 * @throws What {@link readJsonPage} throws for a stale or invalid page, or `EVIDENCE_UNAVAILABLE` if routing/pagination metadata collides with a secret.
 * @example
 * readMaskedJsonPage(service, 'codebook://runs/r1/x', { note: 'hunter2' }).masked // => true
 */
export function readMaskedJsonPage(
  service: StudyService,
  baseUri: string,
  value: unknown,
  page?: string,
  options?: MaskedJsonPageOptions,
): ResourceContent {
  const hasSnapshot =
    typeof (service as Partial<StudyService>).snapshotLearnerSecrets ===
    'function'
  if (!hasSnapshot && !options?.secretSnapshot) {
    const resource = readJsonPage(
      baseUri,
      service.maskLearnerSecretsInData(value),
      page,
    )
    return 'text' in resource ? { ...resource, masked: true } : resource
  }
  const snapshot = options?.secretSnapshot ?? service.snapshotLearnerSecrets()
  const payload = options?.alreadyMaskedPayload
    ? value
    : options?.maskAllStrings
      ? maskAllStringsInValue(value, snapshot.secrets)
      : maskLearnerSecretData(value, snapshot.secrets)
  // Finalize `reading` prose once and carry it through unchanged so secrets like `content` + `mask` never re-trigger on `[masked]`.
  const reading = maskLearnerSecretText(
    JSON_PAGE_READING_TEXT,
    snapshot.secrets,
  )
  const resource = readJsonPage(baseUri, payload, page, reading)
  if (!('text' in resource)) return resource
  assertSafeRoutingEnvelope(resource, snapshot.secrets)
  return { ...resource, masked: true, maskedEpoch: snapshot.epoch }
}
