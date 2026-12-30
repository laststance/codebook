import { z } from 'zod'

import { chromeExtensionLearningReferenceSchema } from './chromeExtensionLearningSchemas'
import { HISTORY_SHARED_MAX_SEQUENCE } from './constants'
import { nodeServerLearningReferenceSchema } from './nodeServerLearningSchemas'
import { buildNodeLearningMaterialContentSchema } from './nodeTestHistorySchemas'

/** Every entry a step of any history profile may cite (a node-script or rust-test history cites stops, outputs and its end): a node-server history has the request, stops, outputs, the response, the request failure or the sign-in (its own reference schema); a node-test history has stops, outputs and the result; a chrome-extension history has captured stops (with their context), pauses, operations and the result. One schema for both, so a malformed step is refused at its own element, whichever profile its study id names. */
const [
  requestReference,
  serverStopReference,
  outputReference,
  responseReference,
  requestFailedReference,
  signInReference,
] = nodeServerLearningReferenceSchema.options
// Citations of either profile share one schema, so every sequence takes the largest history's bound; the service parses again with the study's own profile schema.
const sharedSequence = z
  .number()
  .int()
  .positive()
  .max(HISTORY_SHARED_MAX_SEQUENCE)
const nodeHistoryReferenceSchema = z.discriminatedUnion('type', [
  requestReference.extend({ sequence: sharedSequence }),
  outputReference.extend({ sequence: sharedSequence }),
  responseReference.extend({ sequence: sharedSequence }),
  requestFailedReference.extend({ sequence: sharedSequence }),
  signInReference.extend({ sequence: sharedSequence }),
  // A stop of a node-server history, or of a chrome-extension history (which also names its context, and optionally its target URL or worker generation).
  z.strictObject({
    ...serverStopReference.shape,
    sequence: sharedSequence,
    context: z.string().min(1).max(64).optional(),
    targetUrl: z.string().min(1).max(2_048).optional(),
    workerGeneration: z.number().int().nonnegative().optional(),
  }),
  // A pause of a chrome-extension history.
  chromeExtensionLearningReferenceSchema.options[1],
  // An operation of a chrome-extension history.
  chromeExtensionLearningReferenceSchema.options[3],
  z.strictObject({
    type: z.literal('result'),
    sequence: sharedSequence,
  }),
  // The end of a node-script history (a Script replay) or a rust-test history (a Rust test replay); the service parses again with the script schema.
  z.strictObject({
    type: z.literal('end'),
    sequence: sharedSequence,
  }),
])

/**
 * The content `codebook_explain_node_history` and the Study pane accept for either history profile, which the service parses again with the schema of the profile the study id resolves to, so a citation that does not fit that profile is refused as `INVALID_REFERENCE` naming it.
 * @example nodeHistoryLearningMaterialContentSchema.parse({ question, title, summary, participants, steps })
 */
export const nodeHistoryLearningMaterialContentSchema =
  buildNodeLearningMaterialContentSchema(
    nodeHistoryReferenceSchema,
    'Required for an observed or source-derived step: an entry of this history by its sequence number. node-test: a stop (with its sourceHash), an output (with its channel) or the result. node-script, rust-test, rust-bin, swift-test, bash-script and php-test: a stop (with its sourceHash), an output (with its channel) or the end. node-server: the request, a stop (with its sourceHash), an output (with its channel), the response, the request failure or the sign-in. chrome-extension: a captured stop (with its sourceHash and its context, page, content-script, service-worker or api-server), a pause (with its context), an operation or the result. Omit it only for an unknown step.',
    'Give it the reference of an entry of this history ({type, sequence}, with sourceHash for a stop and channel for an output): node-test cites stops, outputs and the result, node-script, rust-test, rust-bin, swift-test, bash-script and php-test stops, outputs and the end, node-server the request, stops, outputs, the response, the request failure or the sign-in, chrome-extension captured stops (with context), pauses, operations and the result; or label it unknown.',
  )
