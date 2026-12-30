import { z } from 'zod'

import { learningItemSchema } from '../identitySchemas'
import { NODE_HISTORY_PROFILES } from '../nodeHistoryRepository'
import { nodeLearningStepIdSchema } from '../nodeTestHistorySchemas'
import {
  presentationModeSchema,
  presentationPoseInvalidatedSchema,
  presentationPoseRestoredSchema,
  presentationPoseSchema,
} from '../presentationSchemas'
import { explainNodeHistorySchema } from '../schemas'
import { repositoryHashSchema } from '../sourceSchemas'
import { studyIdSchema } from '../studyModel'
import { openReplayPressSchema } from '../utils/openReplayButton'
import { openRequestNumberSchema } from '../utils/readOpenRequest'
import { webviewFocusReceiptSchema } from '../webviewFocusSchemas'

import { stripSizeSchema } from './replayPanelHeight'

const actionSchema = z.enum([
  'run',
  'click',
  'continue',
  'stop',
  'connect',
  'return-current',
  'return-wiki',
  'open-article',
  'source',
  'current-file',
  'focus-app',
  'focus-context',
  'read-app',
  'read-source',
  'read-context',
  'enlarge-app',
  'enlarge-context',
  'outline',
  'arrange',
  'retry',
  'reload-recording',
  'show-variables',
  'show-explanation',
])
/** A control of the reader, as a pane's button or an editor command names it ({@link StudyWorkspace.action}). */
export type ReaderAction = z.infer<typeof actionSchema>
const revisionShape = { revision: z.number().int().nonnegative() }
// The number a Study pane gives its request to open a Saved studies entry; {@link StudyWorkspace.receivePaneMessage} answers it.
const openRequestShape = { openRequest: openRequestNumberSchema.optional() }
const nodeHistoryProfileSchema = z.enum(NODE_HISTORY_PROFILES)

/** Every message a pane of the reader may send; {@link PaneMessages} carries them out. */
export const messageSchema = z.discriminatedUnion('type', [
  webviewFocusReceiptSchema,
  z.strictObject({ type: z.literal('ready') }),
  openReplayPressSchema,
  z.strictObject({
    type: z.literal('rendered'),
    ...revisionShape,
    itemId: learningItemSchema,
    snapshotUri: z.string().optional(),
    presentationRevision: z.number().int().nonnegative().optional(),
    presentationControlRevision: z.number().int().nonnegative().optional(),
    presentationMode: presentationModeSchema.optional(),
  }),
  presentationPoseSchema,
  presentationPoseRestoredSchema,
  presentationPoseInvalidatedSchema,
  z.strictObject({
    type: z.literal('action'),
    ...revisionShape,
    action: actionSchema,
  }),
  z.strictObject({
    type: z.literal('select'),
    ...revisionShape,
    itemId: learningItemSchema,
  }),
  z.strictObject({
    type: z.literal('tab'),
    ...revisionShape,
    tab: z.enum(['overview', 'live', 'recording']),
  }),
  z.strictObject({
    type: z.literal('playback'),
    ...revisionShape,
    action: z.enum(['play', 'pause', 'seek']),
    expectedRevision: z.number().int().nonnegative(),
    positionMs: z.number().finite().nonnegative().optional(),
    // A press of a summary step names it: several steps can stand at one moment ({@link ChosenReplayStep}).
    stepId: nodeLearningStepIdSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('history'),
    ...revisionShape,
    studyId: studyIdSchema,
    ...openRequestShape,
  }),
  z.strictObject({
    type: z.literal('delete-study'),
    ...revisionShape,
    studyId: studyIdSchema,
    /** Exact non-browser profile when removing or listing a non-browser replay; omitted for browser studies. */
    profile: nodeHistoryProfileSchema.optional(),
    /** Explicit entry family sent by the pane so a browser study sharing a `studyId` with a non-browser replay stays unambiguously targetable. */
    targetKind: z.enum(['browser', 'node']).optional(),
    // The number the asking pane gave this delete request; every state of the removal it starts or is refused with echoes it.
    removalRequest: openRequestNumberSchema.optional(),
    // Set by a pane of a window without a Trash on a request for a study's files that it sends by itself, because its open "Remove by hand" follows the host; a request the learner made by opening the disclosure or pressing the delete button carries none.
    unprompted: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('copy-study-files'),
    ...revisionShape,
    studyId: studyIdSchema,
    /** Exact non-browser profile when copying listed paths for a non-browser replay; omitted for browser studies. */
    profile: nodeHistoryProfileSchema.optional(),
    /** Explicit entry family sent by the pane so browser paths never fall back to a colliding non-browser replay. */
    targetKind: z.enum(['browser', 'node']).optional(),
  }),
  // A pane's document says when it gains and when it loses the keyboard focus; the reader keeps the Learning summary's last report.
  z.strictObject({ type: z.literal('pane-focus'), focused: z.boolean() }),
  // The bottom panel's document says how high it is drawn and how high the replay's controls need it ({@link ReplayPanelHeight}).
  stripSizeSchema.extend({ type: z.literal('strip-size') }),
  z.strictObject({
    type: z.literal('node-history'),
    ...revisionShape,
    studyId: studyIdSchema,
    /** Exact non-browser profile chosen in Saved studies so colliding studyIds open the selected profile. */
    profile: nodeHistoryProfileSchema.optional(),
    ...openRequestShape,
  }),
  z.strictObject({
    type: z.literal('node-history-understanding'),
    ...revisionShape,
    studyId: studyIdSchema,
    understood: z.boolean(),
  }),
  // The learner's press of one step's I understand this step check; the extension hashes the saved step itself.
  z.strictObject({
    type: z.literal('step-understanding'),
    ...revisionShape,
    studyId: studyIdSchema,
    stepId: nodeLearningStepIdSchema,
    // The hash of the step the page shows; only compared, the saved hash is computed from the saved step.
    stepHash: repositoryHashSchema,
    understood: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('node-history-material'),
    ...revisionShape,
    ...explainNodeHistorySchema.shape,
  }),
  z.strictObject({
    type: z.literal('node-history-page'),
    ...revisionShape,
    studyId: studyIdSchema,
    page: z.number().int().nonnegative(),
  }),
  z.strictObject({
    type: z.literal('node-history-step'),
    ...revisionShape,
    studyId: studyIdSchema,
    direction: z.enum(['previous', 'next']),
    // Previous stop and Next stop move by stop, the event buttons by event (DS12).
    unit: z.enum(['event', 'stop']).optional(),
  }),
  z.strictObject({
    type: z.literal('node-history-event'),
    ...revisionShape,
    studyId: studyIdSchema,
    sequence: z.number().int().positive(),
    // A summary step's action names its step, which the section then shows with the event (DS21).
    stepId: nodeLearningStepIdSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('node-history-stop'),
    ...revisionShape,
    studyId: studyIdSchema,
    sequence: z.number().int().positive(),
  }),
  z.strictObject({
    type: z.literal('node-history-playback'),
    ...revisionShape,
    studyId: studyIdSchema,
    action: z.enum(['play', 'pause', 'seek']),
    positionMs: z.number().finite().nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('understanding'),
    ...revisionShape,
    understood: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('presentation'),
    ...revisionShape,
    presentationId: z.uuid(),
    expectedRevision: z.number().int().nonnegative(),
    mode: presentationModeSchema,
    action: z.enum(['select', 'restore', 'save-preference']),
  }),
])

/** A validated message of a pane. */
export type PaneMessage = z.infer<typeof messageSchema>
/** The pane messages of the named types. @example const message: PaneMessageOf<'history'> = { type: 'history', revision: 4, studyId } */
export type PaneMessageOf<Type extends PaneMessage['type']> = Extract<
  PaneMessage,
  { type: Type }
>
