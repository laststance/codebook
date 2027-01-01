import { z } from 'zod'

import {
  IMAGE_BASE64_LIMIT_CHARS,
  MAX_UI_TEXT_CHARS,
  type VIEWPORT_STUDY_VERSION,
} from './constants'
import { repositoryItemSchema } from './identitySchemas'
import { studyIdSchema } from './legacyStudySchemas'

export const profileSchema = z.literal('repository-browser')
export const itemSchema = repositoryItemSchema
export const capturePhaseSchema = z.enum([
  'before',
  'paused-browser',
  'paused-server',
  'after',
])
export const capturedImageSchema = z.discriminatedUnion('status', [
  z.strictObject({
    phase: capturePhaseSchema,
    status: z.literal('captured'),
    base64: z.string().max(IMAGE_BASE64_LIMIT_CHARS),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    phase: capturePhaseSchema,
    status: z.enum(['pending', 'failed', 'absent']),
    reason: z.string().max(MAX_UI_TEXT_CHARS),
    // Present as `true` only in Format 28 on an `absent` capture whose image hash matched a learner secret.
    hashRedacted: z.literal(true).optional(),
  }),
])
export const selectionSchema = z.strictObject({
  studyId: studyIdSchema.optional(),
  profile: profileSchema,
  itemId: repositoryItemSchema,
  follow: z.boolean(),
  tab: z.enum(['overview', 'live']),
})
export const learnerDecisionSchema = z.strictObject({
  id: z.uuid(),
  item: repositoryItemSchema,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  understood: z.boolean(),
  at: z.iso.datetime(),
})
export interface StudyCatalogEntry {
  id: string
  savedAt: string
  /** The Learning Library's label of the study, once it is known; only entries whose `outcome` does not start with it have one, and only {@link SavedReplays} adds it. */
  label?: string
  profile?:
    | 'repository-browser'
    | 'node-test'
    | 'node-server'
    | 'chrome-extension'
    | 'node-script'
    | 'rust-test'
    | 'rust-bin'
    | 'swift-test'
    | 'bash-script'
    | 'php-test'
  /**
   * `newer` marks a study a newer Codebook saved in a format this one cannot read: it is listed and counted, never opened, repaired or deleted here, and its `reason` is the sentence that says so.
   * `archive-missing` marks what is left of a study whose archive is gone (a catalog sidecar, a recording), as after its files were removed by hand in part: it is listed so that the rest can be removed, never opened or repaired, and it has no `reason`.
   */
  format:
    | 'legacy-v1'
    | 'v2'
    | 'v3'
    | 'v4'
    | 'v5'
    | 'v6'
    | 'v7'
    | 'v8'
    | 'v9'
    | 'v10'
    | 'v11'
    | 'v12'
    | 'v13'
    | 'v14'
    | 'v16'
    | 'v17'
    | 'v18'
    | 'v19'
    | 'v20'
    | 'v21'
    | 'v22'
    | 'v24'
    | 'v25'
    | 'v26'
    | 'v27'
    | 'v28'
    | 'v31'
    | 'v32'
    | 'v33'
    | 'v34'
    | 'v35'
    | `v${typeof VIEWPORT_STUDY_VERSION}`
    | 'v29'
    | 'v30'
    | 'v23'
    | 'v15'
    | 'node-test-history'
    | 'newer'
    | 'archive-missing'
  outcome: string
  metadata: 'legacy-unverified' | 'validated' | 'unavailable'
  reason?: string
  /** Set for a history whose format only a later Codebook reads; a browser study says it by its `format`. */
  isFromNewerCodebook?: true
}
