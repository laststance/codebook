import { z } from 'zod'

import { bashScriptConfigSchema } from './bashScriptConfigSchemas'
import { chromeExtensionConfigSchema } from './chromeExtensionConfigSchemas'
import {
  configuredFactPathSchema,
  inspectionIndexRefSchema,
} from './configuredStudySchemas'
import {
  CHROME_EXTENSION_PROFILE,
  EXTENSION_CLICK_ACTION,
  NODE_SCRIPT_PROFILE,
  NODE_SERVER_ACTION,
  NODE_SERVER_PROFILE,
  NODE_TEST_PROFILE,
  REPOSITORY_BROWSER_ACTION,
  REPOSITORY_BROWSER_PROFILE,
  REPOSITORY_OPERATION_ACTION,
  KEY_LENGTH_LIMIT,
  LARAVEL_ADAPTER,
  LEARNER_LANGUAGE_NOTE,
  MAX_EXPLANATION_CHARS,
  MAX_VALUE_PATHS,
  REFERENCE_LENGTH_LIMIT,
  RUST_BIN_PROFILE,
  RUST_TEST_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
} from './constants'
import { learningSummarySchema } from './learningSummarySchemas'
import { studyIdSchema } from './legacyStudySchemas'
import { nodeHistoryLearningMaterialContentSchema } from './nodeHistoryLearningSchemas'
import { nodeScriptConfigSchema } from './nodeScriptConfigSchemas'
import { nodeServerConfigSchema } from './nodeServerConfigSchemas'
import { nodeTestConfigSchema } from './nodeTestConfigSchemas'
import { phpInspectionPathSchema } from './phpInspectionPathSchema'
import { phpTestConfigSchema } from './phpTestConfigSchemas'
import { explainersInputSchema } from './replayFigures/explainerRecords'
import {
  inspectionPathSchema,
  javaScriptServerConfigSchema,
  laravelRepositoryConfigSchema,
  liveRepositoryConfigSchema,
  selectorSchema,
} from './repositoryConfigSchemas'
import { rustBinConfigSchema } from './rustBinConfigSchemas'
import { rustTestConfigSchema } from './rustTestConfigSchemas'
import { swiftTestConfigSchema } from './swiftTestConfigSchemas'
import { reactScriptsPortProblem } from './utils/reactScriptsPortProblem'

const instanceShape = { instanceId: z.uuid() }
const runShape = { ...instanceShape, runId: z.uuid() }
const key = z.string().min(1).max(KEY_LENGTH_LIMIT)
/** Refuses what only a start refuses: today one rule, the port of a react-scripts app ({@link reactScriptsPortProblem}). Called by {@link startRepositoryConfigSchema} and {@link publishedRepositoryConfigSchema}. */
function validateStartRules(
  configuration: z.infer<typeof liveRepositoryConfigSchema>,
  context: z.RefinementCtx,
): void {
  if (
    configuration.adapter !== 'react-scripts-dev' ||
    !('devServer' in configuration)
  )
    return
  for (const [name, value] of Object.entries(
    configuration.devServer?.env ?? {},
  )) {
    const message = reactScriptsPortProblem(name, value)
    if (message !== undefined)
      context.addIssue({
        code: 'custom',
        path: ['devServer', 'env', name],
        message,
      })
  }
}
/**
 * The `repository-browser` configuration a new start accepts: {@link liveRepositoryConfigSchema} with the rules only a start enforces.
 * Why it exists: a saved study keeps the configuration of its run and is read with the live shape, so a rule that became stricter after that run must not make its replay unreadable.
 * Read by {@link startIntentSchema}.
 * @example startRepositoryConfigSchema.safeParse({ ...configuration, adapter: 'react-scripts-dev', devServer: { env: { PORT: 'abc' } } }).success // => false
 */
export const startRepositoryConfigSchema =
  liveRepositoryConfigSchema.superRefine(validateStartRules)
/** The part of it that `codebook_start` publishes, and by which it refuses every adapter but `laravel-dev`: that one's schema stands at `codebook://help/laravel-dev`, so no chat carries it with the tool. */
const publishedRepositoryConfigSchema =
  javaScriptServerConfigSchema.superRefine(validateStartRules)
/** The configurations of the profiles whose declarations the tool boundary validates itself (repository-browser and node-test): a refusal there is the SDK's input validation error, as before node-server existed. */
const checkedStartConfigurationSchema = z.union([
  publishedRepositoryConfigSchema,
  nodeTestConfigSchema,
])
/** Says whether a start declares a page of a Laravel application, whose refusals name its own fields alone. Called by {@link startSchema}. @example declaresLaravelStart({ adapter: 'laravel-dev' }) // => true */
const declaresLaravelStart = (configuration: object): boolean =>
  'adapter' in configuration && configuration.adapter === LARAVEL_ADAPTER
/** The node-server, node-script, rust-test, rust-bin, swift-test, bash-script, php-test and chrome-extension member of the start's configuration: any object. The SDK validates the input before the handler runs, so a strict member would answer the SDK's "Input validation error" and never reach `INVALID_CONFIGURATION`, which lists every violation and names the profile's help (D4); {@link StudyService.start} parses it with its profile schema. */
const nodeServerStartConfigurationSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'For profile repository-browser with adapter laravel-dev: the declaration described by codebook://help/laravel-dev; for profile node-server: the declaration described by codebook://help/node-server; for profile node-script: the declaration described by codebook://help/node-script; for profile rust-test: the declaration described by codebook://help/rust-test; for profile rust-bin: the declaration described by codebook://help/rust-bin; for profile swift-test: the declaration described by codebook://help/swift-test; for profile bash-script: the declaration described by codebook://help/bash-script; for profile php-test: the declaration described by codebook://help/php-test; for profile chrome-extension: the declaration described by codebook://help/chrome-extension, with acknowledgedPermissions inside it when the manifest declares permissions that reach outside the test profile. A wrong one is answered with INVALID_CONFIGURATION listing every violation.',
  )

/** The profiles whose configuration the service checks with their own schema, so their start answers with the profile's own refusal. */
const PROFILES_CHECKED_BY_THE_SERVICE: ReadonlySet<string> = new Set([
  NODE_SERVER_PROFILE,
  NODE_SCRIPT_PROFILE,
  RUST_TEST_PROFILE,
  RUST_BIN_PROFILE,
  SWIFT_TEST_PROFILE,
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
  CHROME_EXTENSION_PROFILE,
])

// MCP requires an object root; the service resolves its closed domain variant before reserving any effects.
export const startSchema = z
  .strictObject({
    ...instanceShape,
    profile: z.string().min(1).max(KEY_LENGTH_LIMIT),
    key,
    configuration: z
      .union([
        publishedRepositoryConfigSchema,
        nodeTestConfigSchema,
        nodeServerStartConfigurationSchema,
      ])
      .optional(),
  })
  .superRefine((input, context) => {
    // The permissive node-server member must not loosen the other profiles: their configurations are checked exactly as before.
    if (
      input.configuration === undefined ||
      PROFILES_CHECKED_BY_THE_SERVICE.has(input.profile)
    )
      return
    const checked = (
      declaresLaravelStart(input.configuration)
        ? laravelRepositoryConfigSchema
        : checkedStartConfigurationSchema
    ).safeParse(input.configuration)
    if (!checked.success)
      for (const issue of checked.error.issues)
        context.addIssue({
          ...issue,
          path: ['configuration', ...issue.path],
        })
  })
export const startIntentSchema = z.discriminatedUnion('profile', [
  z.strictObject({
    ...instanceShape,
    profile: z.literal(REPOSITORY_BROWSER_PROFILE),
    key,
    configuration: startRepositoryConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(NODE_TEST_PROFILE),
    key,
    configuration: nodeTestConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(NODE_SERVER_PROFILE),
    key,
    configuration: nodeServerConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(NODE_SCRIPT_PROFILE),
    key,
    configuration: nodeScriptConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(RUST_TEST_PROFILE),
    key,
    configuration: rustTestConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(RUST_BIN_PROFILE),
    key,
    configuration: rustBinConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(SWIFT_TEST_PROFILE),
    key,
    configuration: swiftTestConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(BASH_SCRIPT_PROFILE),
    key,
    configuration: bashScriptConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(PHP_TEST_PROFILE),
    key,
    configuration: phpTestConfigSchema,
  }),
  z.strictObject({
    ...instanceShape,
    profile: z.literal(CHROME_EXTENSION_PROFILE),
    key,
    configuration: chromeExtensionConfigSchema,
  }),
])
export const runSchema = z.strictObject(runShape)
export const actionSchema = z.strictObject({
  ...runShape,
  key,
  action: z.enum([
    REPOSITORY_BROWSER_ACTION,
    REPOSITORY_OPERATION_ACTION,
    NODE_SERVER_ACTION,
    EXTENSION_CLICK_ACTION,
  ]),
  correctedSelector: selectorSchema
    .optional()
    .describe(
      'Only for repository-operation, and only while the run resource shows operationRefused: the CSS selector to use for that operation in place of the declared one. Everything else of the operation stays as declared.',
    ),
})
export const continueSchema = z.strictObject({
  ...runShape,
  participant: z.enum(['server', 'browser', 'extension']),
  sessionId: z.string().min(1).max(KEY_LENGTH_LIMIT),
  threadId: z.number().int().nonnegative(),
  generation: z.number().int().positive(),
  answer: z
    .literal('next')
    .optional()
    .describe(
      'Optional; the run resource\'s continueArguments carry it. With "next" the call answers when the run committed its next pause, is ready for its next operation, observed its result or ended, and returns the run\'s state beside accepted; next names which (result-not-seen: the run ended and its declared result was not seen, so never claim it). Without it the call answers as soon as the continuation is acknowledged.',
    ),
})
export const revealSchema = z.strictObject({
  ...runShape,
  snapshotUri: z.string().max(REFERENCE_LENGTH_LIMIT),
})
// The tool's own path: the saved format keeps configuredFactPathSchema, and the service saves a bare path under its captured key.
const explainValuePathSchema = z
  .string()
  .refine(
    (value) =>
      configuredFactPathSchema.safeParse(value).success ||
      inspectionPathSchema.safeParse(value).success ||
      phpInspectionPathSchema.safeParse(value).success ||
      inspectionIndexRefSchema.safeParse(value).success,
    'Use a captured fact key, value:<path>, type:<path>, inspection:<index>, or the path alone when the snapshot captured one fact with that path.',
  )
  .describe(
    'A captured fact key of this snapshot: value:<path>, type:<path>, or inspection:<index>. The path alone is accepted when exactly one captured fact of the snapshot has that path, and the explanation is saved under that key.',
  )
export const explainSchema = z.strictObject({
  ...runShape,
  key,
  snapshotUri: z.string().max(REFERENCE_LENGTH_LIMIT),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  valuePaths: z.array(explainValuePathSchema).min(1).max(MAX_VALUE_PATHS),
  interpretation: z
    .string()
    .min(1)
    .max(MAX_EXPLANATION_CHARS)
    .describe(LEARNER_LANGUAGE_NOTE),
  learningSummary: learningSummarySchema.optional(),
  explainers: explainersInputSchema,
})
export const explainNodeHistorySchema = z.strictObject({
  studyId: studyIdSchema,
  expectedRevision: z.number().int().nonnegative(),
  content: nodeHistoryLearningMaterialContentSchema,
  explainers: explainersInputSchema,
})
export type StartIntent = z.infer<typeof startIntentSchema>
export type StartInput = z.infer<typeof startSchema>
export type ActionInput = z.infer<typeof actionSchema>
export type ContinueInput = z.infer<typeof continueSchema>
export type RunInput = z.infer<typeof runSchema>
export type RevealInput = z.infer<typeof revealSchema>
export type ExplainInput = z.infer<typeof explainSchema>
export type ExplainNodeHistoryInput = z.infer<typeof explainNodeHistorySchema>
