import { z } from 'zod'

import { apiServerDeclarationSchema } from './apiServerDeclarationSchema'
import {
  ASK_LEARNER_SECRET,
  CONFIGURED_OBSERVATION_LIMIT,
  EXPO_WEB_API_SERVER_MINIMUM_API,
  LARAVEL_ADAPTER,
  CROSS_RUNTIME_CONFIG_VERSION,
  OPERATIONS_CONFIG_VERSION,
  OPERATIONS_REPOSITORY_BROWSER_ADAPTERS,
  PRESS_KEY_LIMIT_CHARS,
  REPOSITORY_BROWSER_ADAPTERS,
  REPOSITORY_OPERATION_LIMIT,
  VITE_API_SERVER_MINIMUM_API,
  VITE_SERVER_STOP_MINIMUM_API,
  SIGN_IN_PATH_LIMIT,
  BOOK_MAX_ANCHORS,
  BOOK_TITLE_LIMIT_CHARS,
  LEARNER_LANGUAGE_NOTE,
  REPOSITORY_ATTRIBUTE_LIMIT_CHARS,
  REPOSITORY_CONDITION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_CONFIG_VERSION,
  REPOSITORY_FORBIDDEN_INSPECTION_SEGMENTS,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_INSPECTION_PATH_LIMIT_CHARS,
  REPOSITORY_INSPECTION_SEGMENT_LIMIT,
  REPOSITORY_LITERAL_LIMIT_CHARS,
  REPOSITORY_RESERVED_INSPECTION_ROOTS,
  REPOSITORY_SELECTOR_LIMIT_CHARS,
  REPOSITORY_STORAGE_ENTRY_LIMIT,
  REPOSITORY_STORAGE_KEY_LIMIT_CHARS,
  REPOSITORY_STORAGE_LIMIT_BYTES,
  REPOSITORY_STORAGE_VALUE_LIMIT_CHARS,
  REPOSITORY_ENTRY_PATH_LIMIT_CHARS,
  REPOSITORY_INPUT_LIMIT,
  RESULT_CONDITION_RULE,
  SELF_DECLARED_BINDING_HELP,
  CALLBACK_SCOPE_HELP,
  TYPING_PACE_MAX_MS,
  TYPING_PACE_MIN_MS,
} from './constants'
import { devServerDeclarationSchema } from './devServerDeclarationSchema'
import type { Participant } from './domainTypes'
import { bookIdSchema } from './identitySchemas'
import { libraryDeclarationSchema } from './libraryDeclarationSchema'
import {
  phpInspectionPathSchema,
  PHP_INSPECTIONS_DESCRIPTION,
} from './phpInspectionPathSchema'
import { phpServerDeclarationSchema } from './phpServerDeclarationSchema'
import {
  REVERSE_PROXY_ADAPTER_MESSAGE,
  REVERSE_PROXY_HTTP_SESSION_MESSAGE,
  REVERSE_PROXY_LIBRARY_MESSAGE,
  REVERSE_PROXY_ORIGIN_REFUSAL_MESSAGES,
  reverseProxyDeclarationSchema,
  type ReverseProxyDeclaration,
} from './reverseProxyDeclarationSchema'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import { declaresEntryBrowserStop } from './utils/declaresEntryBrowserStop'
import { declaresPressOperation } from './utils/declaresPressOperation'
import { declaresReverseProxy } from './utils/declaresReverseProxy'
import { declaresStopHold } from './utils/declaresStopHold'
import { isRepositoryPathInFolder } from './utils/isRepositoryPathInFolder'
import { missingValueInspectionMessage } from './utils/missingValueInspectionMessage'
import { normalizedSignInPathname } from './utils/normalizedSignInPathname'
import { pageIssuesOf } from './utils/pageIssuesOf'
import { parseReverseProxyOrigin } from './utils/parseReverseProxyOrigin'
import { parsePressKey } from './utils/pressKey'
import { proxyPathIssueOf } from './utils/proxyPathIssueOf'
import { refusedDevServerCommand } from './utils/refusedDevServerCommand'
import { typedTextIssueOf } from './utils/typedTextIssueOf'
import { viewportDeclarationSchema } from './viewportDeclarationSchema'

/** A CSS selector as every profile declares one: 1 to the selector limit, no control characters. */
export const selectorSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_SELECTOR_LIMIT_CHARS)
  .regex(/^[^\x00-\x1f\x7f]+$/)
/** A literal text value (an input's text, an expected value) up to the literal limit. */
export const literalSchema = z.string().max(REPOSITORY_LITERAL_LIMIT_CHARS)
export const repositoryEntryPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_ENTRY_PATH_LIMIT_CHARS)
  .refine((value) => {
    if (
      !value.startsWith('/') ||
      value.startsWith('//') ||
      /[\\#\u0000-\u0020\u007f]/.test(value)
    )
      return false
    try {
      const segments = value.split('?')[0]!.split('/').map(decodeURIComponent)
      return segments.every(
        (segment) =>
          segment !== '.' &&
          segment !== '..' &&
          !/[\\/\u0000-\u001f\u007f]/.test(segment),
      )
    } catch {
      return false
    }
  }, 'Use a same-origin absolute path without traversal, fragments or encoded separators.')
/**
 * One sign-in route of a version 3 configuration: a same-origin absolute path without a query, compared with the page's `location.pathname`.
 * Read by {@link operationsConfigurationShape}'s `signInPaths`; the saved-session store keeps the last declared paths for its setup.
 * @example signInPathSchema.parse('/login') // '/login'
 */
export const signInPathSchema = repositoryEntryPathSchema.refine(
  (value) => !value.includes('?'),
  'A sign-in path is compared with location.pathname: leave out the query.',
)
const reservedRoots = new Set<string>(REPOSITORY_RESERVED_INSPECTION_ROOTS)
const forbiddenSegments = new Set<string>(
  REPOSITORY_FORBIDDEN_INSPECTION_SEGMENTS,
)

// Only bounded property reads can become generated debugger expressions; no caller supplies executable code.
export const inspectionPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_INSPECTION_PATH_LIMIT_CHARS)
  .regex(/^[A-Za-z_$][A-Za-z\d_$]*(?:\.[A-Za-z_$][A-Za-z\d_$]*)*$/)
  .refine((path) => {
    const segments = path.split('.')
    return (
      segments.length <= REPOSITORY_INSPECTION_SEGMENT_LIMIT &&
      !reservedRoots.has(segments[0]!) &&
      segments.every((segment) => !forbiddenSegments.has(segment))
    )
  }, `Use up to ${REPOSITORY_INSPECTION_SEGMENT_LIMIT} identifier segments without reserved roots or prototype access.`)
const repositoryInspectionSchema = z.strictObject({
  path: inspectionPathSchema,
  mode: z.enum(['value', 'type']),
  required: z.boolean(),
})
/** The rule every stop's inspections follow, said where an agent reads last before it declares a run: the description of each `inspections` field in the input schema of `codebook_start`, for both profiles, each followed by what that profile does with a binding the stop's own line declares and then by what a stop inside a callback reads ({@link CALLBACK_SCOPE_HELP}). */
const INSPECTIONS_RULE =
  'Every stop needs at least one inspection with mode "value" and required true, of a primitive the stop can read (for an object, one of its members); type inspections may be added beside it, and a stop cannot consist of type inspections only.'
/** The inspection rule of a repository-browser stop, which Codebook requests after its own line when that line declares a binding the stop requires ({@link ConfiguredBrowserRun}), followed by what a stop inside a callback reads. */
const INSPECTIONS_RULE_DESCRIPTION = `${INSPECTIONS_RULE} ${SELF_DECLARED_BINDING_HELP} ${CALLBACK_SCOPE_HELP}`
/** The inspections of one declared repository-browser stop, described with {@link INSPECTIONS_RULE_DESCRIPTION}; every `inspections` field of that profile is this schema. */
const stopInspectionsSchema = z
  .array(repositoryInspectionSchema)
  .min(1)
  .max(REPOSITORY_INSPECTION_LIMIT)
  .describe(INSPECTIONS_RULE_DESCRIPTION)
/** The inspections of one node-test stop: the same schema, described with the rule for a stop Codebook requests where it was declared, followed by what a stop inside a callback reads; every `inspections` field of that profile is this schema. */
export const nodeTestStopInspectionsSchema = stopInspectionsSchema.describe(
  `${INSPECTIONS_RULE} A required value is read when the debugger pauses, before the stop's line runs, so a binding that the stop's own line declares has no value there; require a value that already exists before that line, or declare the stop on a later line. ${CALLBACK_SCOPE_HELP}`,
)
export const repositoryConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('visible'), selector: selectorSchema }),
  z.strictObject({
    kind: z.literal('text'),
    selector: selectorSchema,
    equals: literalSchema,
  }),
  z.strictObject({
    kind: z.literal('attribute'),
    selector: selectorSchema,
    attribute: z
      .string()
      .min(1)
      .max(REPOSITORY_ATTRIBUTE_LIMIT_CHARS)
      .regex(/^[A-Za-z_][A-Za-z\d_.:-]*$/),
    equals: literalSchema.nullable(),
  }),
])
/** Where a page failure is: a declared condition by its index, or the click target when absent. */
const conditionIndexSchema = z.number().int().nonnegative().optional()
/** How many elements a text condition's selector matched when it matched several; one element is the ordinary case and is not reported. */
const severalElementsSchema = z.number().int().min(2)
/**
 * What the owned page reports for the declared DOM condition or click target that does not hold, read by {@link ConfiguredBrowserRun} and handed to {@link configuredConditionHint}.
 * `textDifference` is a relation to the declared literal, never page text, and only a text mismatch may carry it; `matchedElements` counts the elements a text condition's selector matched when it matched several and none of them reads the expected text; `candidates` holds counts of the page's controls, never their text, and only a missing click target may carry it. Any other key or value fails the read instead of being dropped.
 */
export const configuredDomFailureSchema = z.union([
  z.strictObject({
    conditionIndex: conditionIndexSchema,
    reason: z.literal('text-mismatch'),
    textDifference: z.literal('surrounding-text').optional(),
    matchedElements: severalElementsSchema.optional(),
  }),
  z.strictObject({
    conditionIndex: conditionIndexSchema,
    reason: z.literal('click-target-missing'),
    // How many controls the page holds, as counts only; absent in a page answer that predates it.
    candidates: z
      .strictObject({
        button: z.number().int().nonnegative(),
        link: z.number().int().nonnegative(),
        field: z.number().int().nonnegative(),
      })
      .optional(),
  }),
  z.strictObject({
    conditionIndex: conditionIndexSchema,
    reason: z.enum([
      'invalid-selector',
      'selector-missing',
      'selector-not-unique',
      'not-visible',
      'attribute-mismatch',
      'click-target-not-unique',
      'click-target-not-visible',
      'click-target-disabled',
      'click-target-obscured',
    ]),
  }),
])
/**
 * What the owned page reports, with a read whose conditions hold, for each text condition that held on one of several elements its selector matched, as counts only; read by {@link ConfiguredBrowserRun}, which journals it.
 */
export const configuredTextReadingsSchema = z
  .array(
    z.strictObject({
      conditionIndex: z.number().int().nonnegative(),
      matchedElements: severalElementsSchema,
      readingElements: z.number().int().positive(),
    }),
  )
  .max(REPOSITORY_CONDITION_LIMIT)
const conditionsSchema = z
  .array(repositoryConditionSchema)
  .min(1)
  .max(REPOSITORY_CONDITION_LIMIT)
const storageSchema = z
  .array(
    z.strictObject({
      key: z.string().min(1).max(REPOSITORY_STORAGE_KEY_LIMIT_CHARS),
      value: z.string().max(REPOSITORY_STORAGE_VALUE_LIMIT_CHARS),
    }),
  )
  .max(REPOSITORY_STORAGE_ENTRY_LIMIT)
  .superRefine((entries, context) => {
    // Duplicate keys make initialization order part of intent and are rejected rather than overwritten.
    if (new Set(entries.map((entry) => entry.key)).size !== entries.length)
      context.addIssue({
        code: 'custom',
        message: 'Initial storage keys must be unique.',
      })
    if (
      Buffer.byteLength(JSON.stringify(entries)) >
      REPOSITORY_STORAGE_LIMIT_BYTES
    )
      context.addIssue({
        code: 'custom',
        message: `Initial storage exceeds ${REPOSITORY_STORAGE_LIMIT_BYTES} bytes.`,
      })
  })

export const repositoryBookSelectionSchema = z.strictObject({
  bookId: bookIdSchema,
  revision: z.number().int().positive(),
  nodeId: bookIdSchema,
  anchorIndex: z
    .number()
    .int()
    .nonnegative()
    .max(BOOK_MAX_ANCHORS - 1),
})
export const repositorySourceStopSchema = z.strictObject({
  path: repositoryPathSchema,
  hash: repositoryHashSchema,
  line: z.number().int().positive(),
  column: z.number().int().positive(),
})

/** Text inserted into elements before an action: up to the input limit, each selector once. Shared by repository-browser's `initialInputs` and a chrome-extension click's `inputs`. */
export const repositoryInputsSchema = z
  .array(z.strictObject({ selector: selectorSchema, text: literalSchema }))
  .max(REPOSITORY_INPUT_LIMIT)
  .refine(
    (inputs) =>
      new Set(inputs.map((input) => input.selector)).size === inputs.length,
    'Input selectors must be distinct.',
  )

/** The title every operation carries: 1 to the book title limit, distinct within a run. */
const operationTitleSchema = z
  .string()
  .min(1)
  .max(BOOK_TITLE_LIMIT_CHARS)
  .describe(LEARNER_LANGUAGE_NOTE)

const repositoryConfigurationShape = z.strictObject({
  version: z.literal(REPOSITORY_CONFIG_VERSION),
  adapter: z.enum(REPOSITORY_BROWSER_ADAPTERS),
  book: repositoryBookSelectionSchema,
  source: repositorySourceStopSchema,
  action: z.strictObject({
    title: operationTitleSchema,
    selector: selectorSchema,
    before: conditionsSchema,
    after: conditionsSchema,
  }),
  inspections: stopInspectionsSchema,
  additionalStops: z
    .array(
      z.strictObject({
        line: z.number().int().positive(),
        column: z.number().int().positive(),
        inspections: stopInspectionsSchema,
      }),
    )
    .max(CONFIGURED_OBSERVATION_LIMIT - 1)
    .optional(),
  entryPath: repositoryEntryPathSchema.optional(),
  initialInputs: repositoryInputsSchema.optional(),
  initialStorage: storageSchema.optional(),
})

const crossRuntimeConfigurationShape = repositoryConfigurationShape.extend({
  version: z.literal(CROSS_RUNTIME_CONFIG_VERSION),
  participant: z.enum(['browser', 'server']),
  additionalStops: z
    .array(
      z.strictObject({
        participant: z.enum(['browser', 'server']),
        source: repositoryConfigurationShape.shape.source,
        anchorIndex: repositoryConfigurationShape.shape.book.shape.anchorIndex,
        inspections: repositoryConfigurationShape.shape.inspections,
      }),
    )
    .max(CONFIGURED_OBSERVATION_LIMIT - 1)
    .optional(),
})

/**
 * A page of the application, as a stop or an operation of a version 3 run names it (API 1.76): the path of one page (`/orders/17`), or a route pattern for every page of a route (`/orders/[id]`).
 * Read by {@link repositoryOperationSchema} and by the stops; {@link validatePages} says where it may stand and {@link isPageOf} compares it with an address.
 * @example declaredPageSchema.parse('/orders/[id]/edit') // => '/orders/[id]/edit'
 */
const declaredPageSchema = repositoryEntryPathSchema
  .refine(
    (value) => !value.includes('?'),
    'Name the page by its path, without a query.',
  )
  .refine(
    // The spelling of other routers would be taken for a path and refused only once the operations before it were sent.
    (value) =>
      value
        .split('/')
        .every(
          (segment) =>
            !/^[:*]/.test(segment) &&
            /^(?:[^[\]]*|\[\[?[^[\]]+\]?\])$/.test(segment),
        ),
    'Write a changing part of the path in square brackets, as in /orders/[id].',
  )
  .describe(
    'The page of the application: its path, for example "/orders/17", or a route pattern for every page of a route, for example "/orders/[id]". Without origin, query and fragment.',
  )
/** What every operation may declare besides its own fields: the conditions that prove it took effect (the run-level `after` takes this place for the last operation that declares none), and the page it acts on. */
const operationSharedSchema = {
  after: conditionsSchema.optional(),
  page: declaredPageSchema.optional(),
}
/**
 * One declared operation of a version 3 run: `text` into a text-like or number input (its `text`, or `secret: "ask-learner"` for a secret control, never both), `choose` an option of a native single `<select>`, `click` a unique visible enabled target, `press` one key (its `key` spelling is checked by {@link validatePressOperations}; `selector` optionally names the element to focus first), or `open` an address of the application.
 * Read by {@link operationsConfigurationShape}; {@link ConfiguredBrowserRun} sends each one through its own `repository-operation` action.
 */
const repositoryOperationSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('text'),
      title: operationTitleSchema,
      selector: selectorSchema,
      text: literalSchema.optional(),
      secret: z.literal(ASK_LEARNER_SECRET).optional(),
      /** Types the text key by key instead of inserting it at once (API 1.69); its bounds are {@link typedTextIssueOf}'s. */
      typing: z
        .strictObject({
          everyMs: z
            .number()
            .int()
            .min(TYPING_PACE_MIN_MS)
            .max(TYPING_PACE_MAX_MS),
        })
        .optional(),
      ...operationSharedSchema,
    })
    .refine(
      (operation) =>
        (operation.text === undefined) !== (operation.secret === undefined),
      'A text operation declares exactly one of text and secret: "ask-learner".',
    ),
  z.strictObject({
    kind: z.literal('choose'),
    title: operationTitleSchema,
    selector: selectorSchema,
    value: literalSchema,
    ...operationSharedSchema,
  }),
  z.strictObject({
    kind: z.literal('click'),
    title: operationTitleSchema,
    selector: selectorSchema,
    ...operationSharedSchema,
  }),
  z.strictObject({
    kind: z.literal('press'),
    title: operationTitleSchema,
    key: z.string().min(1).max(PRESS_KEY_LIMIT_CHARS),
    selector: selectorSchema.optional(),
    ...operationSharedSchema,
  }),
  z.strictObject({
    kind: z.literal('open'),
    title: operationTitleSchema,
    /** The address to open, as the learner types it or loads the page again (API 1.77); {@link openIssuesOf} says where it may stand. */
    path: repositoryEntryPathSchema,
    ...operationSharedSchema,
  }),
])
/** The stop-to-operation link every stop of a version 3 run declares: the 1-based operation after whose input the stop is armed, or 0 for the entry render (server stops only; {@link validateOperations} refuses 0 on a browser stop). */
const afterOperationSchema = z
  .number()
  .int()
  .min(0)
  .max(REPOSITORY_OPERATION_LIMIT)
/** How a version 3 stop treats the program once its observation is committed: `explain` (the default) holds it until `codebook_continue`; `record` resumes at once, for a request the app bounds with its own deadline (API 1.43; on a stop of the repository's own server API 1.72). */
export const stopHoldSchema = z.enum(['explain', 'record'])

/** Which of the copies that Next compiles of one file a server stop means: the one that the project's proxy or middleware runs, for a file that pages use as well (API 1.77). The proxy's own file needs no word of it. */
const stopRunsInSchema = z.literal('proxy')

/** One further stop of a version 3 configuration, after the first one, which stands at the configuration's root. */
const operationsAdditionalStopSchema = z.strictObject({
  participant: z.enum(['browser', 'server']),
  source: repositorySourceStopSchema,
  anchorIndex: repositoryBookSelectionSchema.shape.anchorIndex,
  inspections: stopInspectionsSchema,
  afterOperation: afterOperationSchema,
  hold: stopHoldSchema.optional(),
  page: declaredPageSchema.optional(),
  runsIn: stopRunsInSchema.optional(),
})

/**
 * The version 3 configuration: version 2's fields without `initialInputs` and `action`, the run-level `before` and `after`, 1 to 16 ordered `operations`, and an `afterOperation` on every stop. Only version 3 may name the third adapter, `react-scripts-dev` (browser stops only).
 * Called through {@link operationsRepositoryConfigSchema}, which adds the cross-field rules.
 */
const operationsConfigurationShape = z.strictObject({
  version: z.literal(OPERATIONS_CONFIG_VERSION),
  adapter: z.enum(OPERATIONS_REPOSITORY_BROWSER_ADAPTERS),
  book: repositoryBookSelectionSchema,
  source: repositorySourceStopSchema,
  participant: z.enum(['browser', 'server']),
  afterOperation: afterOperationSchema,
  hold: stopHoldSchema.optional(),
  page: declaredPageSchema.optional(),
  runsIn: stopRunsInSchema.optional(),
  before: conditionsSchema,
  after: conditionsSchema.describe(RESULT_CONDITION_RULE),
  // Omitted only when every stop is an entry-render stop (`afterOperation: 0`); an empty list is refused so the two spellings never mean the same.
  operations: z
    .array(repositoryOperationSchema)
    .min(
      1,
      `configuration.operations is empty: omit the field for a run with no operation, or declare 1 to ${REPOSITORY_OPERATION_LIMIT} operations.`,
    )
    .max(REPOSITORY_OPERATION_LIMIT)
    .optional(),
  inspections: stopInspectionsSchema,
  additionalStops: z
    .array(operationsAdditionalStopSchema)
    .max(CONFIGURED_OBSERVATION_LIMIT - 1)
    .optional(),
  entryPath: repositoryEntryPathSchema.optional(),
  initialStorage: storageSchema.optional(),
  signInPaths: z
    .array(signInPathSchema)
    .min(1)
    .max(SIGN_IN_PATH_LIMIT)
    .optional(),
  session: z.literal('fresh').optional(),
  // Optional, not defaulted: a configuration without it keeps its exact parsed shape; absent and "." both mean the repository root.
  packageRoot: z
    .union([z.literal('.'), repositoryPathSchema])
    .optional()
    .describe(
      'next-dev-webpack, vite-dev, react-scripts-dev and expo-web-dev: the app\'s folder, relative to the opened repository root (for example "apps/web"). Omit it, or declare ".", for an app at the repository root. Stop files and book citations stay repository-relative and must lie inside this folder.',
    ),
  // vite-dev (MCP API 1.34), react-scripts-dev (1.35) and next-dev-webpack (1.36), together with a nested packageRoot: other adapters refuse the key as unknown in validateOperations, and the service refuses a root run with the reason library-needs-package-root.
  library: libraryDeclarationSchema.optional(),
  // expo-web-dev (MCP API 1.37) and vite-dev (1.38): the app's own Node API server; other adapters refuse the key as unknown in validateOperations.
  apiServer: apiServerDeclarationSchema.optional(),
  // next-dev-webpack (MCP API 1.40): the learner's own local reverse proxy; the adapter, library and origin rules are added by the version 3 refinements.
  reverseProxy: reverseProxyDeclarationSchema.optional(),
  // vite-dev and react-scripts-dev (MCP API 1.63): what the app's own start script cannot say; other adapters refuse the key as unknown in validateOperations.
  devServer: devServerDeclarationSchema.optional(),
  // Every adapter (MCP API 1.85): the size of the run's page.
  viewport: viewportDeclarationSchema.optional(),
})

/** The inspections of a stop of a `laravel-dev` run. A page's stop and a PHP stop name values in two grammars, and only the stop says which one it is, so {@link validateLaravelInspections} checks the paths. */
const laravelStopInspectionsSchema = z
  .array(
    repositoryInspectionSchema.extend({
      path: z.string().min(1).max(REPOSITORY_INSPECTION_PATH_LIMIT_CHARS),
    }),
  )
  .min(1)
  .max(REPOSITORY_INSPECTION_LIMIT)
  .describe(
    `Of a stop with participant "browser": ${INSPECTIONS_RULE_DESCRIPTION} Of a stop with participant "server", in PHP: ${PHP_INSPECTIONS_DESCRIPTION}`,
  )

/**
 * The version 3 configuration of a `laravel-dev` run: the fields of every version 3 run, `phpServer`, and PHP's own paths for the values of a server stop.
 *
 * Why it is a shape of its own and not one more value of `adapter`: the other adapters keep their schema, its published form and its refusals word for word, and leaving this shape out of {@link liveRepositoryConfigSchema} is all it takes to refuse the adapter as an unknown one.
 * Called through {@link laravelRepositoryConfigSchema}, which adds the cross-field rules.
 */
const laravelConfigurationShape = operationsConfigurationShape.extend({
  adapter: z.literal(LARAVEL_ADAPTER),
  inspections: laravelStopInspectionsSchema,
  additionalStops: z
    .array(
      operationsAdditionalStopSchema.extend({
        inspections: laravelStopInspectionsSchema,
      }),
    )
    .max(CONFIGURED_OBSERVATION_LIMIT - 1)
    .optional(),
  packageRoot: operationsConfigurationShape.shape.packageRoot.describe(
    'The folder that holds artisan, relative to the opened repository root. Omit it, or declare ".", for an application at the repository root. A stop of the page lies inside this folder; a PHP stop may lie anywhere in the repository.',
  ),
  phpServer: phpServerDeclarationSchema.optional(),
  assets: z
    .literal('built')
    .optional()
    .describe(
      'Serves the page with the assets that `npm run build` made last (public/build) and starts no Vite dev server. Leave it out unless the learner asks for the built assets, or a stop lies in a built script; a project without Vite needs no such field. A stop of the page then needs a source map of its built script. Not together with devServer.',
    ),
})

/** Any version 3 configuration, as the cross-field rules read it. */
type VersionThreeConfiguration =
  | z.infer<typeof operationsConfigurationShape>
  | z.infer<typeof laravelConfigurationShape>

/**
 * Refuses a repeated sign-in path (after one trailing slash is removed) and a sign-in path that is the entry path.
 * Called by {@link validateOperations}.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation.
 * @example validateSignInPaths({ entryPath: '/login', signInPaths: ['/login'], … }, context) // adds an issue at ['signInPaths', 0]
 */
function validateSignInPaths(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  const entryPathname = normalizedSignInPathname(
    (configuration.entryPath ?? '/').split('?')[0]!,
  )
  const signInPaths = new Set<string>()
  for (const [index, signInPath] of (
    configuration.signInPaths ?? []
  ).entries()) {
    const normalized = normalizedSignInPathname(signInPath)
    // A repeated path (after one trailing slash is removed) adds nothing and hides a typo.
    if (signInPaths.has(normalized))
      context.addIssue({
        code: 'custom',
        path: ['signInPaths', index],
        message: `Sign-in paths must be distinct; "${signInPath}" is declared twice.`,
      })
    // The entry page cannot be a sign-in path: the run would answer SIGN_IN_REQUIRED on its first load.
    if (normalized === entryPathname)
      context.addIssue({
        code: 'custom',
        path: ['signInPaths', index],
        message:
          'The entry path is a sign-in path: the run would always answer SIGN_IN_REQUIRED. Leave signInPaths out to explain the sign-in page itself.',
      })
    signInPaths.add(normalized)
  }
}

/**
 * Lists every declared stop of a version 3 configuration with the configuration path of its source file and of its `afterOperation`, in declared order.
 * Called by {@link validateApiServer}.
 * @param configuration - A parsed version 3 configuration.
 * @returns One entry per stop: participant, source file, `afterOperation` and the two configuration paths.
 * @example declaredStopLocations(configuration)[0]?.sourcePath // => ['source', 'path']
 */
function declaredStopLocations(configuration: VersionThreeConfiguration) {
  return [
    {
      participant: configuration.participant,
      file: configuration.source.path,
      afterOperation: configuration.afterOperation,
      sourcePath: ['source', 'path'],
      afterOperationPath: ['afterOperation'],
    },
    ...(configuration.additionalStops ?? []).map((stop, index) => ({
      participant: stop.participant,
      file: stop.source.path,
      afterOperation: stop.afterOperation,
      sourcePath: ['additionalStops', index, 'source', 'path'],
      afterOperationPath: ['additionalStops', index, 'afterOperation'],
    })),
  ]
}

/**
 * Refuses the `apiServer` rules a field schema cannot state: under `vite-dev` (API 1.38) the API folder may lie inside the app's folder but never equal it or contain it, and `library` is not declared beside it; under `expo-web-dev` (API 1.37) the two folders must not contain one another. `proxyPaths` follows {@link validateProxyPaths}; the stop rules are {@link validateApiServerStops}.
 * Called by {@link validateOperations} for an `expo-web-dev` or `vite-dev` configuration; does nothing without `apiServer`. The check is lexical: symbolic links are resolved when the run starts.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation, each naming its field.
 * @example validateApiServer({ adapter: 'expo-web-dev', packageRoot: 'apps/mobile', apiServer: { packageRoot: 'apps/mobile/api', … }, … }, context) // adds an issue at ['apiServer', 'packageRoot']
 */
function validateApiServer(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  const { apiServer } = configuration
  if (apiServer === undefined) return
  const appRoot = configuration.packageRoot ?? '.'
  if (configuration.adapter === 'vite-dev') {
    if (configuration.library !== undefined)
      context.addIssue({
        code: 'custom',
        path: ['apiServer'],
        message:
          'apiServer and library cannot be declared on one vite-dev run; declare the library run or the API run, not both.',
      })
    // The API may sit inside the app's folder (an app at the root with the API in a subfolder); equal folders and an app inside the API's folder leave a stop with no single owner.
    if (isRepositoryPathInFolder(apiServer.packageRoot, appRoot))
      context.addIssue({
        code: 'custom',
        path: ['apiServer', 'packageRoot'],
        message: `apiServer.packageRoot "${apiServer.packageRoot}" equals or contains the app's packageRoot "${appRoot}"; declare the API's folder inside the app's folder or beside it, never around it.`,
      })
  } else if (
    // The participant of a stop follows from its folder, so neither folder may contain the other.
    isRepositoryPathInFolder(appRoot, apiServer.packageRoot) ||
    isRepositoryPathInFolder(apiServer.packageRoot, appRoot)
  )
    context.addIssue({
      code: 'custom',
      path: ['apiServer', 'packageRoot'],
      message: `apiServer.packageRoot "${apiServer.packageRoot}" and the app's packageRoot "${appRoot}" must not contain one another; declare the API's own package folder outside the app's folder.`,
    })
  validateProxyPaths(configuration.adapter, apiServer.proxyPaths, context)
  validateApiServerStops(configuration, context)
}

/**
 * Refuses `apiServer.proxyPaths` under any adapter but `vite-dev` (Metro does not proxy), and applies the {@link proxyPathIssueOf} rules under `vite-dev`.
 * Called by {@link validateApiServer}.
 * @param adapter - The configuration's adapter.
 * @param proxyPaths - The declared prefixes, or `undefined` when omitted.
 * @param context - The refinement context that receives one issue per violation, each naming `apiServer.proxyPaths[i]` or the list.
 * @example validateProxyPaths('expo-web-dev', ['/api'], context) // adds an issue at ['apiServer', 'proxyPaths']
 */
function validateProxyPaths(
  adapter: string,
  proxyPaths: readonly string[] | undefined,
  context: z.RefinementCtx,
): void {
  if (proxyPaths === undefined) return
  if (adapter !== 'vite-dev') {
    context.addIssue({
      code: 'custom',
      path: ['apiServer', 'proxyPaths'],
      message:
        "apiServer.proxyPaths is accepted on vite-dev only: Metro does not proxy, and an Expo page calls the API's own origin.",
    })
    return
  }
  for (const { index, message } of proxyPathIssueOf(proxyPaths))
    context.addIssue({
      code: 'custom',
      path:
        index === undefined
          ? ['apiServer', 'proxyPaths']
          : ['apiServer', 'proxyPaths', index],
      message,
    })
}

/**
 * Refuses a browser stop that lies outside the app's folder, or (under `vite-dev`, where the app's folder may contain the API's) inside the API's folder; both refusals name the `participant` to declare for a stop in the API folder.
 * Called by {@link validateApiServerStops} for each browser stop.
 * @param configuration - A parsed version 3 configuration that declares `apiServer`.
 * @param file - The stop's source file, repository-relative.
 * @param sourcePath - The configuration path of the stop's `source.path`, where the issue lands.
 * @param isInsideApi - Whether `file` lies inside `apiServer.packageRoot`.
 * @param context - The refinement context that receives the issue.
 * @example validateBrowserStopFolder(configuration, 'server/src/page.ts', ['source', 'path'], true, context) // adds an issue at ['source', 'path'] (vite-dev)
 */
function validateBrowserStopFolder(
  configuration: VersionThreeConfiguration,
  file: string,
  sourcePath: (string | number)[],
  isInsideApi: boolean,
  context: z.RefinementCtx,
): void {
  const apiRoot = configuration.apiServer?.packageRoot ?? '.'
  const appRoot = configuration.packageRoot ?? '.'
  const field = `configuration.${sourcePath.join('.')}`
  const participantAdvice =
    ' Declare participant "server" for a stop in the API folder.'
  if (!isRepositoryPathInFolder(appRoot, file))
    context.addIssue({
      code: 'custom',
      path: sourcePath,
      message: `With apiServer, a browser stop must lie inside the app's packageRoot "${appRoot}"; ${file} is declared at ${field}.${isInsideApi ? participantAdvice : ''}`,
    })
  // The Vite app may contain the API folder, so the app-folder rule above cannot tell the two apart.
  else if (configuration.adapter === 'vite-dev' && isInsideApi)
    context.addIssue({
      code: 'custom',
      path: sourcePath,
      message: `With apiServer, a browser stop must lie outside apiServer.packageRoot "${apiRoot}"; ${file} is declared at ${field}.${participantAdvice}`,
    })
}

/**
 * Refuses the stop rules of a configuration that declares `apiServer`: a server stop must lie inside the API folder, a browser stop inside the app's folder (and under `vite-dev` outside the API folder), and a server stop needs an operation to follow (`afterOperation` 1 or more). A wrong-folder refusal names the `participant` to declare.
 * Called by {@link validateApiServer}.
 * @param configuration - A parsed version 3 configuration that declares `apiServer`.
 * @param context - The refinement context that receives one issue per violation.
 * @example validateApiServerStops(configuration, context) // adds an issue at ['additionalStops', 0, 'source', 'path'] for a server stop outside the API folder
 */
function validateApiServerStops(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  const { apiServer } = configuration
  if (apiServer === undefined) return
  for (const stop of declaredStopLocations(configuration)) {
    const field = `configuration.${stop.sourcePath.join('.')}`
    const isInsideApi = isRepositoryPathInFolder(
      apiServer.packageRoot,
      stop.file,
    )
    if (stop.participant === 'server' && !isInsideApi)
      context.addIssue({
        code: 'custom',
        path: stop.sourcePath,
        message: `A server stop must lie inside apiServer.packageRoot "${apiServer.packageRoot}"; ${stop.file} is declared at ${field}. Declare participant "browser" for a stop outside the API folder.`,
      })
    if (stop.participant === 'browser')
      validateBrowserStopFolder(
        configuration,
        stop.file,
        stop.sourcePath,
        isInsideApi,
        context,
      )
    if (stop.participant === 'server' && stop.afterOperation === 0)
      context.addIssue({
        code: 'custom',
        path: stop.afterOperationPath,
        message: `afterOperation 0 is declared at configuration.${stop.afterOperationPath.join('.')}, but an API server stop needs an operation: entry-load API stops are not supported (API ${apiServerMinimumApiOf(configuration.adapter)}); declare the operation whose request reaches the API and afterOperation 1 or more.`,
      })
  }
}

/**
 * Refuses the rules of a stop in server code the Vite dev server runs in its own process (API 1.67), which a field schema cannot state: it follows an operation (`afterOperation` 1 or more), lies in a JavaScript or TypeScript file, and is not declared beside `library`.
 * Called by {@link validateOperations}; does nothing for another adapter, for a run with `apiServer` ({@link validateApiServerStops}) and for a run of browser stops only.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation, each naming its field.
 * @example validateViteServerStops({ adapter: 'vite-dev', participant: 'server', afterOperation: 0, … }, context) // adds an issue at ['afterOperation']
 */
function validateViteServerStops(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  if (configuration.adapter !== 'vite-dev' || configuration.apiServer) return
  const serverStops = declaredStopLocations(configuration).filter(
    (stop) => stop.participant === 'server',
  )
  if (serverStops.length > 0 && configuration.library !== undefined)
    context.addIssue({
      code: 'custom',
      path: ['library'],
      message:
        'A server stop and library cannot be declared on one vite-dev run: the page and the server would run two copies of the library. Declare the library run with browser stops, or the server stop without library.',
    })
  for (const stop of serverStops) {
    if (stop.afterOperation === 0)
      context.addIssue({
        code: 'custom',
        path: stop.afterOperationPath,
        message: `afterOperation 0 is declared at configuration.${stop.afterOperationPath.join('.')}, but a server stop of a vite-dev run needs an operation: the server render of the entry page is not paused (API ${VITE_SERVER_STOP_MINIMUM_API}). Declare the operation whose request runs the line, for example a click on a link that loads its data from the server, and afterOperation 1 or more.`,
      })
    if (!JAVASCRIPT_OR_TYPESCRIPT_FILE.test(stop.file))
      context.addIssue({
        code: 'custom',
        path: stop.sourcePath,
        message: `A server stop of a vite-dev run lies in a JavaScript or TypeScript file; ${stop.file} is declared at configuration.${stop.sourcePath.join('.')}. Declare participant "browser" for a stop in a component's page code, or stop in the server module it calls.`,
      })
  }
}

/** The files a server stop of a `vite-dev` run can lie in: a component's server render is not paused, and no other file is code the server runs. */
const JAVASCRIPT_OR_TYPESCRIPT_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i

/** The files of a PHP stop. A Blade template ends so too: which of its lines PHP runs, {@link checkPhpStopLines} says once it can read the file. */
const PHP_FILE = /\.php$/

/**
 * Words why a `laravel-dev` stop cannot lie in its file: a PHP stop needs a PHP file, and a page's stop none.
 * Called by {@link validateLaravelStops} for each stop.
 * @param stop - The stop's participant and repository-relative file.
 * @param field - The dotted configuration path of that file.
 * @returns The refusal sentence, or `undefined` for a file the stop can lie in.
 * @example laravelStopFileRefusal({ participant: 'server', file: 'app/Models/Order.php' }, 'configuration.source.path') // => undefined
 */
function laravelStopFileRefusal(
  stop: { participant: Participant; file: string },
  field: string,
): string | undefined {
  const isPhpFile = PHP_FILE.test(stop.file)
  if (stop.participant === 'server' && !isPhpFile)
    return `A server stop of a laravel-dev run lies in a PHP file; ${stop.file} is declared at ${field}. Declare participant "browser" for a stop in the page's own code.`
  return stop.participant === 'browser' && isPhpFile
    ? `A browser stop of a laravel-dev run lies in a file of the page; ${stop.file} is declared at ${field}. Declare participant "server" for a stop in PHP.`
    : undefined
}

/**
 * Checks the paths of one `laravel-dev` stop's inspections in the grammar of its participant: JavaScript's of the page, PHP's of the server.
 * Called by {@link validateLaravelStops} for each stop.
 * @param participant - Where the stop pauses.
 * @param inspections - The stop's inspections.
 * @param path - The configuration path of the inspections.
 * @param context - The refinement context that receives each issue of a path at that path.
 * @example validateLaravelInspections('server', [{ path: 'data.title', … }], ['inspections'], context) // adds an issue at ['inspections', 0, 'path']
 */
function validateLaravelInspections(
  participant: Participant,
  inspections: readonly { path: string }[],
  path: (string | number)[],
  context: z.RefinementCtx,
): void {
  const grammar =
    participant === 'server' ? phpInspectionPathSchema : inspectionPathSchema
  for (const [index, inspection] of inspections.entries())
    for (const { message } of grammar.safeParse(inspection.path).error
      ?.issues ?? [])
      context.addIssue({
        code: 'custom',
        path: [...path, index, 'path'],
        message,
      })
}

/**
 * Refuses the rules of a `laravel-dev` configuration that a field schema cannot state: `devServer` has no server beside `assets: "built"`, and each stop follows an operation, lies in a file of its participant ({@link laravelStopFileRefusal}) and names its values in that participant's grammar ({@link validateLaravelInspections}).
 * Called by {@link laravelRepositoryConfigSchema}.
 * @param configuration - A parsed `laravel-dev` configuration.
 * @param context - The refinement context that receives one issue per violation, each naming its field.
 * @example validateLaravelStops({ afterOperation: 0, … }, context) // adds an issue at ['afterOperation']
 */
function validateLaravelStops(
  configuration: z.infer<typeof laravelConfigurationShape>,
  context: z.RefinementCtx,
): void {
  if (configuration.assets !== undefined && configuration.devServer)
    context.addIssue({
      code: 'custom',
      path: ['devServer'],
      message:
        'devServer speaks to the Vite dev server, and assets "built" starts none. Declare one of the two.',
    })
  const declaredInspections = [
    configuration.inspections,
    ...(configuration.additionalStops ?? []).map((stop) => stop.inspections),
  ]
  for (const [index, stop] of declaredStopLocations(configuration).entries()) {
    if (stop.afterOperation === 0)
      context.addIssue({
        code: 'custom',
        path: stop.afterOperationPath,
        message: `configuration.${stop.afterOperationPath.join('.')} is 0 for a stop under adapter "${LARAVEL_ADAPTER}". A stop there follows an operation: declare 1 or more, for example the press on the link that opens the page.`,
      })
    const fileRefusal = laravelStopFileRefusal(
      stop,
      `configuration.${stop.sourcePath.join('.')}`,
    )
    if (fileRefusal !== undefined)
      context.addIssue({
        code: 'custom',
        path: stop.sourcePath,
        message: fileRefusal,
      })
    validateLaravelInspections(
      stop.participant,
      declaredInspections[index] ?? [],
      // The inspections stand beside the stop's source.
      [...stop.sourcePath.slice(0, -2), 'inspections'],
      context,
    )
  }
}

/**
 * Refuses a press whose `key` is outside the grammar, and a press that is not the last operation and declares no `after`.
 * Called by {@link validateOperations}; the issues sit at `operations[i].key` and `operations[i].after`, and each message stands alone (the path is the issue's `path`).
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation.
 * @example validatePressOperations(configuration, context) // adds an issue at ['operations', 2, 'key'] for "Ctrl+k"
 */
function validatePressOperations(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  const operations = configuration.operations ?? []
  for (const [index, operation] of operations.entries()) {
    if (operation.kind !== 'press') continue
    const parsed = parsePressKey(operation.key)
    if (!parsed.ok)
      context.addIssue({
        code: 'custom',
        path: ['operations', index, 'key'],
        message: parsed.message,
      })
    // The last operation may rely on the run-level `after`; an earlier press has no other proof that the key worked.
    if (operation.after === undefined && index < operations.length - 1)
      context.addIssue({
        code: 'custom',
        path: ['operations', index, 'after'],
        message:
          "A press must say how the run knows the key worked: add an after condition that only the opened UI satisfies, derived from the app's own source.",
      })
  }
}

/**
 * Refuses a `typing` whose text cannot be typed key by key within one operation ({@link typedTextIssueOf}).
 * Called by {@link validateOperations}; each issue sits at `operations[i].typing`, and its message stands alone.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation.
 * @example validateTypedTexts(configuration, context) // adds an issue at ['operations', 0, 'typing'] for a text of 60 characters
 */
function validateTypedTexts(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  for (const [index, operation] of (configuration.operations ?? []).entries()) {
    const issue =
      operation.kind === 'text' ? typedTextIssueOf(operation) : undefined
    if (issue)
      context.addIssue({
        code: 'custom',
        path: ['operations', index, 'typing'],
        message: issue,
      })
  }
}

/**
 * Refuses the `reverseProxy` rules a field schema cannot state: the adapter (D8 item 10), `library` beside it (D19 item 12) and each origin rule of {@link parseReverseProxyOrigin} (D8 items 1 to 6 and 11).
 * Called by {@link validateOperations}; does nothing without `reverseProxy`. Each issue's message stands alone and never echoes the declared value.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation.
 * @example validateReverseProxy({ adapter: 'vite-dev', reverseProxy: { … }, … }, context) // adds an issue at ['reverseProxy']
 */
function validateReverseProxy(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  const { reverseProxy } = configuration
  if (reverseProxy === undefined) return
  // Only a next-dev-webpack run declares it; the issue is custom (not an unknown key) so the message carries the way out.
  if (configuration.adapter !== 'next-dev-webpack') {
    context.addIssue({
      code: 'custom',
      path: ['reverseProxy'],
      message: REVERSE_PROXY_ADAPTER_MESSAGE,
    })
    return
  }
  // The library route has its own preload and package root; no run needs both.
  if (configuration.library !== undefined)
    context.addIssue({
      code: 'custom',
      path: ['reverseProxy'],
      message: REVERSE_PROXY_LIBRARY_MESSAGE,
    })
  const parsed = parseReverseProxyOrigin(reverseProxy.origin)
  if (!parsed.ok)
    context.addIssue({
      code: 'custom',
      path: ['reverseProxy', 'origin'],
      message: REVERSE_PROXY_ORIGIN_REFUSAL_MESSAGES[parsed.item],
    })
  // A saved profile may hold HSTS for the host and upgrade http to an https address the run never proved.
  else if (parsed.scheme === 'http' && configuration.session !== 'fresh')
    context.addIssue({
      code: 'custom',
      path: ['reverseProxy', 'origin'],
      message: REVERSE_PROXY_HTTP_SESSION_MESSAGE,
    })
}

/** The adapters whose dev server a `devServer` declaration speaks to, each with the adapter whose start-script grammar reads its `command`: the page of a Laravel application is served by the project's own Vite. */
const DEV_SERVER_GRAMMARS: ReadonlyMap<
  string,
  Parameters<typeof refusedDevServerCommand>[0]
> = new Map([
  ['vite-dev', 'vite-dev'],
  ['react-scripts-dev', 'react-scripts-dev'],
  [LARAVEL_ADAPTER, 'vite-dev'],
])

/**
 * Refuses `devServer` under any adapter but `vite-dev`, `react-scripts-dev` and `laravel-dev`, and a `devServer.command` that is not one start command of the declared adapter, read with the grammar of its start script.
 * Called by {@link validateOperations}; whether the project's own script needs the command is decided at the start.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation, each naming its field.
 * @example validateDevServer({ adapter: 'vite-dev', devServer: { command: 'node dev.mjs' }, … }, context) // adds an issue at ['devServer', 'command']
 */
function validateDevServer(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  const { adapter, devServer } = configuration
  if (devServer === undefined) return
  // Every other adapter refuses the key exactly as an unknown key of the strict shape.
  const grammar = DEV_SERVER_GRAMMARS.get(adapter)
  if (grammar === undefined) {
    context.addIssue({
      code: 'unrecognized_keys',
      keys: ['devServer'],
      path: [],
    })
    return
  }
  if (devServer.command === undefined) return
  const refused = refusedDevServerCommand(grammar, devServer.command)
  if (refused.length > 0)
    context.addIssue({
      code: 'custom',
      path: ['devServer', 'command'],
      message: `expected the one command that starts the server, such as ${grammar === 'vite-dev' ? '"vite" or "vp dev"' : '"react-scripts start"'}; it holds ${refused.join('; ')}.`,
    })
}

/**
 * Refuses the version 3 rules a field schema cannot state: distinct operation titles, distinct sign-in paths none of which is the entry path, and an `afterOperation` on every stop that names a declared operation and never decreases along the declared stop order.
 * Called by {@link operationsRepositoryConfigSchema}.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation.
 * @example validateOperations(configuration, context) // adds an issue at ['operations', 1, 'title'] for a repeated title
 */
function validateOperations(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  // Only a vite-dev, react-scripts-dev, next-dev-webpack or static-page configuration declares `library`; every other adapter refuses it exactly as an unknown key of the strict shape.
  if (
    configuration.library !== undefined &&
    configuration.adapter !== 'vite-dev' &&
    configuration.adapter !== 'react-scripts-dev' &&
    configuration.adapter !== 'next-dev-webpack' &&
    configuration.adapter !== 'static-page'
  )
    context.addIssue({
      code: 'unrecognized_keys',
      keys: ['library'],
      path: [],
    })
  // Only an expo-web-dev (API 1.37) or vite-dev (API 1.38) configuration declares `apiServer`; every other adapter refuses it exactly as an unknown key of the strict shape.
  if (
    configuration.apiServer !== undefined &&
    configuration.adapter !== 'expo-web-dev' &&
    configuration.adapter !== 'vite-dev'
  )
    context.addIssue({
      code: 'unrecognized_keys',
      keys: ['apiServer'],
      path: [],
    })
  else validateApiServer(configuration, context)
  validateViteServerStops(configuration, context)
  validateReverseProxy(configuration, context)
  validateDevServer(configuration, context)
  const titles = new Set<string>()
  for (const [index, operation] of (configuration.operations ?? []).entries()) {
    // A repeated title makes two operations indistinguishable in the run resource and the replay.
    if (titles.has(operation.title))
      context.addIssue({
        code: 'custom',
        path: ['operations', index, 'title'],
        message: `Operation titles must be distinct; "${operation.title}" is declared twice.`,
      })
    titles.add(operation.title)
  }
  validatePressOperations(configuration, context)
  validateTypedTexts(configuration, context)
  validateSignInPaths(configuration, context)
  validateStopAfterOperations(configuration, context)
  validatePages(configuration, context)
}

/**
 * Words the refusal of a stop that waits for an operation while `operations` is omitted, with the way out its participant has.
 * Called by {@link validateStopAfterOperations}.
 * @param value - The stop's `afterOperation` (1 or more).
 * @param field - The dotted configuration path of that field.
 * @param participant - The stop's participant; a server stop may use afterOperation 0, and so may a browser stop under adapter next-dev-webpack.
 * @param adapter - The configuration's adapter; under `laravel-dev` no stop may use afterOperation 0.
 * @returns The refusal sentence; a browser stop is told to declare the operations only.
 * @example describeOmittedOperationsRefusal(1, 'configuration.afterOperation', 'browser', 'vite-dev') // '… but operations is omitted; declare the operations.'
 */
function describeOmittedOperationsRefusal(
  value: number,
  field: string,
  participant: Participant,
  adapter: string,
): string {
  const advice =
    participant === 'server' && adapter !== LARAVEL_ADAPTER
      ? 'declare the operations, or use afterOperation 0 on every server stop.'
      : 'declare the operations.'
  return `afterOperation ${value} is declared at ${field}, but operations is omitted; ${advice}`
}

/**
 * Words the refusal of each stop declared `afterOperation: 0` that the entry load cannot pause; the other stops have none.
 * Why it exists: only a `next-dev-webpack` page runs client code while the entry opens, and the server response precedes that code, so a server stop of the entry load is declared before its browser stops. Called by {@link validateStopAfterOperations}.
 * @param declared - The stops in declared order: their field path, `afterOperation` and participant.
 * @param adapter - The configuration's adapter.
 * @returns One entry per stop: the refusal sentence naming the field, or `undefined` for a stop of a later operation, a server stop in order and a browser stop under `next-dev-webpack`.
 * @example describeEntryStopRefusals([{ path: ['afterOperation'], value: 0, participant: 'browser' }], 'vite-dev') // ['afterOperation 0 (the entry load) is declared at configuration.afterOperation on a browser stop under adapter "vite-dev", but …']
 */
function describeEntryStopRefusals(
  declared: readonly {
    path: (string | number)[]
    value: number
    participant: Participant
  }[],
  adapter: string,
): (string | undefined)[] {
  // No stop of a laravel-dev run may stand at the entry load; validateLaravelStops says so for both participants.
  if (adapter === LARAVEL_ADAPTER) return declared.map(() => undefined)
  let hasEntryBrowserStop = false
  return declared.map(({ path, value, participant }) => {
    if (value !== 0) return undefined
    const field = `configuration.${path.join('.')}`
    if (participant === 'browser') {
      hasEntryBrowserStop = true
      // Only a next-dev-webpack page loads code in the browser while the entry opens; another adapter has no pause there.
      return adapter === 'next-dev-webpack'
        ? undefined
        : `afterOperation 0 (the entry load) is declared at ${field} on a browser stop under adapter "${adapter}", but only adapter "next-dev-webpack" supports a browser stop at the entry load; declare afterOperation 1 or more for a browser stop.`
    }
    // The server response precedes the client code it renders, so entry-load stops are taken servers first.
    return hasEntryBrowserStop
      ? `afterOperation 0 at ${field} is a server stop declared after a browser stop at afterOperation 0; declare every server stop of the entry load before its browser stops: the server response precedes the client code it renders.`
      : undefined
  })
}

/**
 * Refuses the `afterOperation` rules of a version 3 configuration: 0 (the entry render or load) on a server stop, or on a browser stop only under `next-dev-webpack`, a value no greater than the declared operation count, omitted `operations` only when every stop is 0, and a value that never decreases along the declared stop order.
 * Called by {@link validateOperations}.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation, each naming its field.
 * @example validateStopAfterOperations({ participant: 'browser', afterOperation: 0, … }, context) // adds an issue at ['afterOperation']
 */
function validateStopAfterOperations(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  const declared = [
    {
      path: ['afterOperation'],
      value: configuration.afterOperation,
      participant: configuration.participant,
      hold: configuration.hold,
    },
    ...(configuration.additionalStops ?? []).map((stop, index) => ({
      path: ['additionalStops', index, 'afterOperation'],
      value: stop.afterOperation,
      participant: stop.participant,
      hold: stop.hold,
    })),
  ]
  const operationCount = configuration.operations?.length ?? 0
  const entryRefusals = describeEntryStopRefusals(
    declared,
    configuration.adapter,
  )
  let previous = 0
  for (const [
    position,
    { path, value, participant, hold },
  ] of declared.entries()) {
    const field = `configuration.${path.join('.')}`
    // An entry render has no request a page waits on, so there is nothing to record without holding.
    if (value === 0 && hold === 'record')
      context.addIssue({
        code: 'custom',
        path: [...path.slice(0, -1), 'hold'],
        message: `hold "record" is declared at configuration.${[...path.slice(0, -1), 'hold'].join('.')}, but its stop has afterOperation 0 (the entry render); a recorded stop needs an operation whose request the page waits on: declare afterOperation 1 or more, or omit hold.`,
      })
    const entryRefusal = entryRefusals[position]
    if (entryRefusal)
      context.addIssue({ code: 'custom', path, message: entryRefusal })
    else if (value > operationCount)
      context.addIssue({
        code: 'custom',
        path,
        message:
          configuration.operations === undefined
            ? describeOmittedOperationsRefusal(
                value,
                field,
                participant,
                configuration.adapter,
              )
            : `afterOperation ${value} is declared at ${field}, but the run declares ${operationCount} operations.`,
      })
    // A later stop cannot belong to an earlier operation than the stop before it: the stops are taken in declared order.
    if (value < previous)
      context.addIssue({
        code: 'custom',
        path,
        message: `afterOperation ${value} at ${field} is lower than the ${previous} of the stop before it; declare the stops in the order of their operations.`,
      })
    previous = Math.max(previous, value)
  }
}

/**
 * Refuses a declared `page` where a run cannot follow it, and a `laravel-dev` run's ninth operation; {@link pageIssuesOf} words each refusal.
 * Called by {@link validateOperations}.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives one issue per violation, each naming its field.
 * @example validatePages({ adapter: 'vite-dev', page: '/orders', … }, context) // adds an issue at ['page']
 */
function validatePages(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  for (const { path, message } of pageIssuesOf(configuration))
    context.addIssue({ code: 'custom', path, message })
}

/** The adapters that seal and debug browser modules only, so a server participant is refused under them. */
const BROWSER_ONLY_ADAPTERS: ReadonlySet<string> = new Set([
  'vite-dev',
  'react-scripts-dev',
  'expo-web-dev',
  'static-page',
])

/** The file names of an Expo Router API route (`+api` with any extension Expo Router resolves: ts, tsx, js, jsx, mjs, cjs, mts, cts): server code, which `expo-web-dev` never observes. */
const EXPO_API_ROUTE_FILE = /\+api\.(?:[cm]?[jt]s|[jt]sx)$/

/**
 * Names the API that first accepts `apiServer` under an adapter.
 * Called by {@link serverStopWayOutOf} and {@link validateApiServerStops}.
 * @param adapter - `expo-web-dev` or any other adapter that declares `apiServer`.
 * @returns "1.37" for `expo-web-dev`, "1.38" otherwise (`vite-dev`).
 * @example apiServerMinimumApiOf('vite-dev') // => '1.38'
 */
function apiServerMinimumApiOf(adapter: string): string {
  return adapter === 'expo-web-dev'
    ? EXPO_WEB_API_SERVER_MINIMUM_API
    : VITE_API_SERVER_MINIMUM_API
}

/**
 * Words the way out of a server participant refusal: `expo-web-dev` can start the app's own API (`apiServer`), and a `vite-dev` run pauses server code from version 3 on.
 * Called by {@link refuseBrowserOnlyServerParticipants}.
 * @param adapter - The configuration's adapter.
 * @param version - The configuration's version; only version 3 accepts either.
 * @returns A sentence starting with a space, or an empty string for an adapter with no server stop at all, or an Expo configuration of a version that refuses `apiServer`.
 * @example serverStopWayOutOf('expo-web-dev', 3) // => " To pause in the app's own Node API, declare apiServer (API 1.37)."
 */
function serverStopWayOutOf(adapter: string, version: number): string {
  if (adapter === 'vite-dev')
    return ` A version 3 configuration pauses server code the Vite dev server runs (API ${VITE_SERVER_STOP_MINIMUM_API}).`
  // Only a version 3 configuration accepts apiServer; a version 2 one refuses the key, so the sentence would point at a dead end.
  if (version !== OPERATIONS_CONFIG_VERSION || adapter !== 'expo-web-dev')
    return ''
  return ` To pause in the app's own Node API, declare apiServer (API ${apiServerMinimumApiOf(adapter)}).`
}

/**
 * Refuses a server participant under `adapter: "react-scripts-dev"`, `"static-page"` or `"expo-web-dev"` (without `apiServer`), which seal and debug browser modules only, and under `"vite-dev"` before version 3, and a stop in an Expo Router API route (`+api.ts`) under `"expo-web-dev"`, which is server code.
 * Called by {@link validateInspections} for both configuration versions, so the public schema, not a later start, rejects it.
 * @param configuration - A parsed configuration of either version.
 * @param context - The refinement context that receives one issue per server participant.
 * @example refuseBrowserOnlyServerParticipants({ adapter: 'vite-dev', participant: 'server', … }, context) // adds an issue at ['participant']
 */
function refuseBrowserOnlyServerParticipants(
  configuration:
    | z.infer<typeof repositoryConfigurationShape>
    | z.infer<typeof crossRuntimeConfigurationShape>
    | VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  if (
    !BROWSER_ONLY_ADAPTERS.has(configuration.adapter) ||
    !('participant' in configuration)
  )
    return
  const declared = [
    { path: ['participant'], participant: configuration.participant },
    ...(configuration.additionalStops ?? []).map((stop, index) => ({
      path: ['additionalStops', index, 'participant'],
      participant: stop.participant,
    })),
  ]
  // A version 3 vite-dev run pauses server code the dev server runs in its own process (API 1.67); its rules are validateViteServerStops's.
  if (
    configuration.version === OPERATIONS_CONFIG_VERSION &&
    configuration.adapter === 'vite-dev'
  )
    return
  // An expo-web-dev run that declares apiServer (API 1.37) starts the app's own Node API, so a server stop is accepted there.
  const hasApiServer =
    configuration.adapter === 'expo-web-dev' &&
    'apiServer' in configuration &&
    configuration.apiServer !== undefined
  for (const { path, participant } of declared)
    if (participant === 'server' && !hasApiServer)
      context.addIssue({
        code: 'custom',
        path,
        message: `adapter "${configuration.adapter}" supports browser stops only; participant "server" is declared at configuration.${path.join('.')}.${serverStopWayOutOf(
          configuration.adapter,
          configuration.version,
        )}`,
      })
  refuseExpoApiRouteStops(configuration, context)
}

/**
 * Refuses a stop declared in an Expo Router API route file under `adapter: "expo-web-dev"`, before any process starts.
 * Called by {@link refuseBrowserOnlyServerParticipants}; an API route is a server participant even when the stop says `browser`.
 * @param configuration - A parsed configuration of any version.
 * @param context - The refinement context that receives one issue per API-route stop.
 * @example refuseExpoApiRouteStops({ adapter: 'expo-web-dev', source: { path: 'apps/mobile/src/app/hello+api.ts', … }, … }, context) // adds an issue at ['source', 'path']
 */
function refuseExpoApiRouteStops(
  configuration: Parameters<typeof refuseBrowserOnlyServerParticipants>[0],
  context: z.RefinementCtx,
): void {
  if (configuration.adapter !== 'expo-web-dev') return
  const declared = [
    { path: ['source', 'path'], file: configuration.source.path },
    ...(configuration.additionalStops ?? []).map((stop, index) => ({
      path: ['additionalStops', index, 'source', 'path'],
      file: stop.source.path,
    })),
  ]
  for (const { path, file } of declared)
    if (EXPO_API_ROUTE_FILE.test(file))
      context.addIssue({
        code: 'custom',
        path,
        message: `adapter "expo-web-dev" supports browser stops only; ${file} is an Expo Router API route (+api), server code, declared at configuration.${path.join('.')}.`,
      })
}

/**
 * Drops a `packageRoot` of "." from a parsed version 3 configuration, so absent and "." are one configuration for the idempotency key, the run and the saved study.
 * Called by {@link StudyService.start} on the parsed start before its signature is taken.
 * @param configuration - Any parsed retained repository configuration.
 * @returns The same object when nothing is dropped, else a copy without `packageRoot`.
 * @example dropDefaultPackageRoot({ version: 3, packageRoot: '.', … }) // => { version: 3, … }
 */
export function dropDefaultPackageRoot<
  Configuration extends { version: number },
>(configuration: Configuration): Configuration {
  if (!('packageRoot' in configuration) || configuration.packageRoot !== '.')
    return configuration
  const { packageRoot: _default, ...rest } = configuration as Configuration & {
    packageRoot: string
  }
  return rest as unknown as Configuration
}

/**
 * Rewrites each press `key` of a parsed version 3 configuration to its canonical spelling, so `Meta+Shift+p` and `Shift+Meta+p` are one configuration for the idempotency key, the run, the saved study and the replay.
 * Called by {@link StudyService.start} beside {@link dropDefaultPackageRoot}; a key outside the grammar is left as written (the schema already refused it).
 * @param configuration - Any parsed repository configuration.
 * @returns The same object when no press key changes, else a copy with canonical keys.
 * @example canonicalizePressKeys({ version: 3, operations: [{ kind: 'press', key: 'Meta+Shift+p', … }] }) // => key 'Shift+Meta+p'
 */
export function canonicalizePressKeys<
  Configuration extends { version: number },
>(configuration: Configuration): Configuration {
  if (
    !('operations' in configuration) ||
    !Array.isArray(configuration.operations)
  )
    return configuration
  const operations: RepositoryOperation[] = configuration.operations
  let didChange = false
  const rewritten = operations.map((operation) => {
    if (operation.kind !== 'press') return operation
    const parsed = parsePressKey(operation.key)
    // An unparseable key stays as written; an already canonical key is not copied.
    if (!parsed.ok || parsed.canonical === operation.key) return operation
    didChange = true
    return { ...operation, key: parsed.canonical }
  })
  return didChange ? { ...configuration, operations: rewritten } : configuration
}

/**
 * Rewrites a declared `reverseProxy.origin` to its canonical spelling, so `https://App.Example.test/` and `https://app.example.test` are one configuration for the idempotency key, the run and the saved study.
 * Called by {@link StudyService.start} beside {@link canonicalizePressKeys}; an origin that does not parse is left as written (the schema already refused it).
 * @param configuration - Any parsed repository configuration.
 * @returns The same object when there is no declaration or the origin is already canonical, else a copy with the canonical origin.
 * @example canonicalizeReverseProxy({ version: 3, reverseProxy: { origin: 'https://App.Example.test/', upstreamPort: 4310 }, … }) // => origin 'https://app.example.test'
 */
export function canonicalizeReverseProxy<
  Configuration extends {
    version: number
    reverseProxy?: ReverseProxyDeclaration
  },
>(configuration: Configuration): Configuration {
  const { reverseProxy } = configuration
  if (reverseProxy === undefined) return configuration
  const parsed = parseReverseProxyOrigin(reverseProxy.origin)
  // An unparseable origin stays as written; an already canonical one is not copied.
  if (!parsed.ok || parsed.origin === reverseProxy.origin) return configuration
  return {
    ...configuration,
    reverseProxy: { ...reverseProxy, origin: parsed.origin },
  }
}

/** Applies shared bounded fact requirements to both retained intent versions without changing their serialized fields. @example validateInspections(configuration, context) */
function validateInspections(
  configuration:
    | z.infer<typeof repositoryConfigurationShape>
    | z.infer<typeof crossRuntimeConfigurationShape>
    | VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  refuseBrowserOnlyServerParticipants(configuration, context)
  // Each ordered stop must independently declare useful, unambiguous facts.
  for (const [index, inspections] of [
    configuration.inspections,
    ...(configuration.additionalStops ?? []).map((stop) => stop.inspections),
  ].entries()) {
    const path = index
      ? ['additionalStops', index - 1, 'inspections']
      : ['inspections']
    // A type-only stop cannot supply the useful actual value required by the configured learning contract; the refusal names the stop and what it declares.
    const missingValueInspection = missingValueInspectionMessage(
      inspections,
      index
        ? `configuration.additionalStops[${index - 1}].inspections`
        : 'configuration.inspections',
    )
    if (missingValueInspection)
      context.addIssue({
        code: 'custom',
        path,
        message: missingValueInspection,
      })
    if (
      new Set(
        inspections.map(
          (inspection) => `${inspection.mode}:${inspection.path}`,
        ),
      ).size !== inspections.length
    )
      context.addIssue({
        code: 'custom',
        path,
        message: 'Inspection mode/path pairs must be unique.',
      })
  }
  if (
    Buffer.byteLength(JSON.stringify(configuration)) >
    REPOSITORY_CONFIG_LIMIT_BYTES
  )
    context.addIssue({
      code: 'custom',
      message: `Repository configuration exceeds ${REPOSITORY_CONFIG_LIMIT_BYTES} bytes.`,
    })
}

// Preserve version 1 bytes while live entry and retained history share the versioned union.
export const repositoryConfigSchema =
  repositoryConfigurationShape.superRefine(validateInspections)
export const crossRuntimeRepositoryConfigSchema =
  crossRuntimeConfigurationShape.superRefine(validateInspections)
/** The version 3 configuration (ordered operations); `codebook_start` accepts it for the `repository-browser` profile and the saved study retains it. */
export const operationsRepositoryConfigSchema =
  operationsConfigurationShape.superRefine((configuration, context) => {
    validateInspections(configuration, context)
    validateOperations(configuration, context)
  })
/**
 * The version 3 configuration of a `laravel-dev` run (API {@link LARAVEL_API}).
 *
 * Read by a start that declares the adapter ({@link startSchema}), as a member of {@link liveRepositoryConfigSchema} and of {@link studyConfigurationSchema}; `codebook://help/laravel-dev` publishes it as {@link publishedLaravelConfigSchema}.
 * @example laravelRepositoryConfigSchema.parse({ version: 3, adapter: 'laravel-dev', phpServer: { env: { QUEUE_CONNECTION: 'sync' } }, … }) // accepted
 */
export const laravelRepositoryConfigSchema =
  laravelConfigurationShape.superRefine((configuration, context) => {
    validateInspections(configuration, context)
    validateOperations(configuration, context)
    validateLaravelStops(configuration, context)
  })
/** Where a stop of a `laravel-dev` run may wait: the entry load pauses nowhere there ({@link validateLaravelStops}). */
const laravelAfterOperationSchema = z
  .number()
  .int()
  .min(1)
  .max(REPOSITORY_OPERATION_LIMIT)
/**
 * The shape of a `laravel-dev` configuration as a chat reads it: what {@link laravelRepositoryConfigSchema} accepts, without the fields that a start refuses under this adapter (`library`, `apiServer`, `reverseProxy`), without `afterOperation` 0 and with `operations` required, since every stop follows one.
 *
 * Why it is not the checked schema itself: the checked one keeps those fields, so that every version 3 configuration has one type and a declared one is refused with its own sentence; published, they read as an offer.
 * Read by `codebook://help/laravel-dev` for its `configurationSchema`; nothing is parsed with it.
 * @example 'library' in publishedLaravelConfigSchema.shape // => false
 */
export const publishedLaravelConfigSchema = laravelConfigurationShape
  .omit({ library: true, apiServer: true, reverseProxy: true })
  .extend({
    operations: laravelConfigurationShape.shape.operations.unwrap(),
    afterOperation: laravelAfterOperationSchema,
    additionalStops: z
      .array(
        operationsAdditionalStopSchema.extend({
          inspections: laravelStopInspectionsSchema,
          afterOperation: laravelAfterOperationSchema,
        }),
      )
      .max(CONFIGURED_OBSERVATION_LIMIT - 1)
      .optional(),
    devServer: devServerDeclarationSchema
      .optional()
      .describe(
        'Speaks to the project\'s own Vite. Declare it only when Vite does not start as the dev script of package.json says: with command for a script that wraps it (concurrently "php artisan serve" "vite" needs command "vite"), or with env for a variable that the Vite config reads. PHP takes its variables from phpServer.env.',
      ),
  })
/**
 * The configurations of every adapter whose page a JavaScript server or Codebook itself serves: all but `laravel-dev`.
 *
 * Why it stands apart: a `laravel-dev` configuration is as long as a version 3 one, so publishing both together would double what every chat carries of `codebook_start`, and each refusal would name the other's fields beside its own.
 * Read by {@link startSchema} for the published input and the refusals of these adapters, by `codebook://help/repository-browser` for its `configurationSchema`, and by {@link liveRepositoryConfigSchema} and {@link retainedRepositoryConfigSchema}.
 * @example javaScriptServerConfigSchema.safeParse({ version: 3, adapter: 'laravel-dev', … }).success // => false
 */
export const javaScriptServerConfigSchema = z.union([
  repositoryConfigSchema,
  crossRuntimeRepositoryConfigSchema,
  operationsRepositoryConfigSchema,
])
/**
 * The configuration `codebook_start` accepts for the `repository-browser` profile: versions 1 to 3, where version 3 may declare `packageRoot` (`next-dev-webpack`, `vite-dev` and `react-scripts-dev`; versions 1 and 2 have no such field and refuse it as an unknown key).
 * Why it exists: the start, its idempotency intent and the source preparation must admit a nested Next app, while a saved study of formats 3 to 8 must not ({@link retainedRepositoryConfigSchema}).
 * Read by {@link startIntentSchema} and {@link prepareRepositoryStudy}; what a chat sees of it is {@link javaScriptServerConfigSchema} and {@link publishedLaravelConfigSchema}.
 * @example liveRepositoryConfigSchema.parse({ version: 3, adapter: 'next-dev-webpack', packageRoot: 'examples/app', ... }) // accepted
 */
export const liveRepositoryConfigSchema = z.union([
  ...javaScriptServerConfigSchema.options,
  laravelRepositoryConfigSchema,
])
/** Why every older retained variant refuses a `static-page` configuration: a run that declares that adapter is saved as format 23 only. */
const FORMAT_23_ONLY_MESSAGE =
  'Only a study of format 23 keeps a static-page configuration.'
/** Why every retained variant but format 24 refuses a stop `hold`: a run whose configuration declares it is saved as format 24 only. */
const FORMAT_24_ONLY_MESSAGE = 'Only a study of format 24 keeps a stop hold.'
/** Why every retained variant but format 25 refuses a browser stop at the entry load: a run whose configuration declares one is saved as format 25 only. */
const FORMAT_25_ONLY_MESSAGE =
  'Only a study of format 25 keeps a browser stop at the entry load.'
/** Why every retained variant refuses `reverseProxy`: a run that declares it is saved as format 22 only. */
const FORMAT_22_ONLY_MESSAGE = 'Only a study of format 22 keeps a reverseProxy.'
/**
 * The configuration of a study of formats 3 to 8: versions 1 to 3 as before, and none of them may carry a `packageRoot` (the field exists only in format 9, see {@link packageRootRepositoryConfigSchema}).
 * The explicit refusal keeps formats 3 to 8 closed although the live version 3 shape ({@link javaScriptServerConfigSchema}) has an optional `packageRoot`; a `laravel-dev` configuration is no member at all, since only format 33 keeps one.
 */
export const retainedRepositoryConfigSchema = javaScriptServerConfigSchema
  .refine(
    (configuration) => !('packageRoot' in configuration),
    'Only a study of format 9 keeps a packageRoot.',
  )
  // A `react-scripts-dev` run is saved as format 11 only (Cycle 0083, DX-10), with or without a packageRoot.
  .refine(
    (configuration) => configuration.adapter !== 'react-scripts-dev',
    'Only a study of format 11 keeps a react-scripts-dev configuration.',
  )
  // An `expo-web-dev` run is saved as format 15 only (Cycle 0089, DX-16), with or without a packageRoot.
  .refine(
    (configuration) => configuration.adapter !== 'expo-web-dev',
    'Only a study of format 15 keeps an expo-web-dev configuration.',
  )
  // A `static-page` run is saved as format 23 only (Cycle 0105), with or without a packageRoot or a library.
  .refine(
    (configuration) => configuration.adapter !== 'static-page',
    FORMAT_23_ONLY_MESSAGE,
  )
  // A run that declares `library` is saved as format 16 (`vite-dev`), 17 (`react-scripts-dev`) or 18 (`next-dev-webpack`) only.
  .refine(
    // An explicit `library: undefined` declares nothing, so it stays the older format.
    (configuration) =>
      !('library' in configuration) || configuration.library === undefined,
    'Only a study of format 16, 17 or 18 keeps a library.',
  )
  // A `vite-dev` run that declares `apiServer` is saved as format 20 only (API 1.38); the live shape accepts the key.
  .refine(
    declaresNoApiServer,
    'Only a study of format 20 keeps a vite-dev apiServer.',
  )
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * Says whether a retained configuration declares no stop `hold` (an explicit `hold: undefined` declares nothing).
 * Called by the refinements of every retained variant but format 24, which an older Codebook reads without the key.
 * @param configuration - A parsed configuration of any version.
 * @returns `true` when neither the top-level stop nor an additional stop declares `hold`.
 * @example declaresNoStopHold({ hold: undefined }) // => true
 */
function declaresNoStopHold(configuration: object): boolean {
  return !declaresStopHold(configuration)
}
/**
 * Says whether a retained configuration declares no browser stop at the entry load (`afterOperation: 0`).
 * Called by the refinements of every retained variant but format 25, which an older Codebook reads without such a stop.
 * @param configuration - A parsed configuration of any version.
 * @returns `true` when no stop is a browser stop at `afterOperation: 0`.
 * @example declaresNoEntryBrowserStop({ participant: 'server', afterOperation: 0 }) // => true
 */
function declaresNoEntryBrowserStop(configuration: object): boolean {
  return !declaresEntryBrowserStop(configuration)
}
/**
 * Says whether a retained configuration declares no `apiServer` (an explicit `apiServer: undefined` declares nothing).
 * Called by the refinements of the retained variants that can hold a `vite-dev` run (formats 3 to 8, 10 and 16), which an older Codebook reads without the key.
 * @param configuration - A parsed configuration of any version.
 * @returns `true` when `apiServer` is absent or undefined.
 * @example declaresNoApiServer({ apiServer: undefined }) // => true
 */
function declaresNoApiServer(configuration: object): boolean {
  return (
    !('apiServer' in configuration) || configuration.apiServer === undefined
  )
}
/**
 * Says whether a retained configuration declares no `reverseProxy` (an explicit `reverseProxy: undefined` declares nothing).
 * Called by the refinements of every retained variant, which an older Codebook reads without the key.
 * @param configuration - A parsed configuration of any version.
 * @returns `true` when `reverseProxy` is absent or undefined.
 * @example declaresNoReverseProxy({ reverseProxy: undefined }) // => true
 */
function declaresNoReverseProxy(configuration: object): boolean {
  return !declaresReverseProxy(configuration)
}
/**
 * Says whether a retained configuration declares no `press` operation.
 * Called by the refinements of every retained variant of formats 7 to 20, which an older Codebook reads without the `press` kind.
 * @param configuration - A parsed configuration of any version.
 * @returns `true` when no operation has `kind: 'press'`.
 * @example declaresNoPress({ operations: [{ kind: 'click' }] }) // => true
 */
function declaresNoPress(configuration: object): boolean {
  return (
    !('operations' in configuration) ||
    !Array.isArray(configuration.operations) ||
    !declaresPressOperation({ operations: configuration.operations })
  )
}
/**
 * Says whether every press key of a configuration is already in canonical spelling.
 * Called by {@link pressRepositoryConfigSchema}: a saved format 21 study holds the spelling the start stored.
 * @param configuration - A parsed version 3 configuration.
 * @returns `true` when every press key parses and equals its canonical spelling.
 * @example pressKeysAreCanonical({ operations: [{ kind: 'press', key: 'Ctrl+k' }] }) // => false
 */
function pressKeysAreCanonical(configuration: {
  operations?: readonly RepositoryOperation[]
}): boolean {
  return (configuration.operations ?? []).every((operation) => {
    if (operation.kind !== 'press') return true
    const parsed = parsePressKey(operation.key)
    return parsed.ok && parsed.canonical === operation.key
  })
}
/**
 * Says whether a retained configuration declares no library (an explicit `library: undefined` declares nothing).
 * Called by the refinements of the retained variants that predate the library formats.
 * @param configuration - A parsed version 3 configuration.
 * @returns `true` when `library` is absent or undefined.
 * @example declaresNoLibrary({ library: undefined }) // => true
 */
function declaresNoLibrary(configuration: { library?: unknown }): boolean {
  return !('library' in configuration) || configuration.library === undefined
}

/**
 * Runs the inspection and operation rules every retained version 3 variant shares.
 * Called as the `superRefine` of the format 10 and format 11 variants.
 * @param configuration - A parsed version 3 configuration.
 * @param context - The refinement context that receives the issues.
 * @example validateRetainedStudyConfiguration(configuration, context) // adds issues for a broken inspection
 */
function validateRetainedStudyConfiguration(
  configuration: VersionThreeConfiguration,
  context: z.RefinementCtx,
): void {
  validateInspections(configuration, context)
  validateOperations(configuration, context)
}
/**
 * The configuration a format 9 study retains: the version 3 `next-dev-webpack` shape with a required `packageRoot` other than `"."`.
 * Read by {@link studyConfigurationSchema}; a run whose package root is `"."` saves the formats 7 or 8 it always did, without the field.
 */
const packageRootRepositoryConfigSchema = operationsConfigurationShape
  .extend({
    adapter: z.literal('next-dev-webpack'),
    packageRoot: repositoryPathSchema.refine(
      (value) => value !== '.',
      'A format 9 study names a package folder other than ".".',
    ),
  })
  .superRefine(validateRetainedStudyConfiguration)
  // A Next run that declares `library` is saved as format 18 only (API 1.36); the shape above would otherwise accept the key.
  .refine(declaresNoLibrary, 'Only a study of format 18 keeps a library.')
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 10 study retains: the version 3 `vite-dev` shape with a required `packageRoot` other than `"."`.
 * Why it exists: 0.2.77.0 validates a format 9 configuration with {@link packageRootRepositoryConfigSchema}, which accepts `next-dev-webpack` only, so a nested Vite run needs its own format to be listed as saved by a newer Codebook. Validated like the format 9 variant (inspections, operations; {@link validateInspections} also refuses a server participant under `vite-dev`).
 * Read by {@link studyConfigurationSchema}; a Vite run whose package root is `"."` saves the format it always did, without the field.
 */
const vitePackageRootRepositoryConfigSchema = operationsConfigurationShape
  .extend({
    adapter: z.literal('vite-dev'),
    packageRoot: repositoryPathSchema.refine(
      (value) => value !== '.',
      'A format 10 study names a package folder other than ".".',
    ),
  })
  .superRefine(validateRetainedStudyConfiguration)
  // A run that declares `library` is saved as format 16 (`vite-dev`), 17 (`react-scripts-dev`) or 18 (`next-dev-webpack`) only.
  .refine(
    declaresNoLibrary,
    'Only a study of format 16, 17 or 18 keeps a library.',
  )
  // A `vite-dev` run that declares `apiServer` is saved as format 20 only.
  .refine(
    declaresNoApiServer,
    'Only a study of format 20 keeps a vite-dev apiServer.',
  )
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 16 study retains: the version 3 `vite-dev` shape with a required `packageRoot` other than `"."` and a required `library` declaration (API 1.34).
 * Why it exists: an older Codebook refuses `library` under `vite-dev` as an unknown key, so a run that declares it takes its own format and is listed there as saved by a newer Codebook. Validated like the format 10 variant (inspections, operations).
 * Read by {@link studyConfigurationSchema}; no earlier format accepts a `library`.
 */
const viteLibraryRepositoryConfigSchema = operationsConfigurationShape
  .extend({
    adapter: z.literal('vite-dev'),
    packageRoot: repositoryPathSchema.refine(
      (value) => value !== '.',
      'A format 16 study names a package folder other than ".".',
    ),
    library: libraryDeclarationSchema,
  })
  .superRefine(validateRetainedStudyConfiguration)
  // A `vite-dev` run that declares `apiServer` is saved as format 20 only; `library` beside it is refused by validateOperations.
  .refine(
    declaresNoApiServer,
    'Only a study of format 20 keeps a vite-dev apiServer.',
  )
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 18 study retains: the version 3 `next-dev-webpack` shape with a required `packageRoot` other than `"."` and a required `library` declaration (API 1.36).
 * Why it exists: an older Codebook refuses `library` under `next-dev-webpack` as an unknown key, so a run that declares it takes its own format and is listed there as saved by a newer Codebook. Validated like the format 9 variant (inspections, operations). A root app never reaches a save: the run is refused with `library-needs-package-root` before anything starts.
 * Read by {@link studyConfigurationSchema}; no earlier format accepts a `library` under this adapter.
 */
const nextLibraryRepositoryConfigSchema = operationsConfigurationShape
  .extend({
    adapter: z.literal('next-dev-webpack'),
    packageRoot: repositoryPathSchema.refine(
      (value) => value !== '.',
      'A format 18 study names a package folder other than ".".',
    ),
    library: libraryDeclarationSchema,
  })
  .superRefine(validateRetainedStudyConfiguration)
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 11 study retains: the version 3 `react-scripts-dev` shape, root (`packageRoot` absent or `"."`) or nested.
 * Why it exists: an older Codebook refuses the adapter value, so every `react-scripts-dev` run takes its own format and is listed there as saved by a newer Codebook (D5). Validated like the format 9 and 10 variants (inspections, operations; {@link validateInspections} also refuses a server participant under `react-scripts-dev`).
 * Read by {@link studyConfigurationSchema}; no earlier format accepts this adapter.
 */
const reactScriptsRepositoryConfigSchema = operationsConfigurationShape
  .extend({ adapter: z.literal('react-scripts-dev') })
  .superRefine(validateRetainedStudyConfiguration)
  // A run that declares `library` is saved as format 17 only.
  .refine(declaresNoLibrary, 'Only a study of format 17 keeps a library.')
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 17 study retains: the version 3 `react-scripts-dev` shape with a required `library` declaration (API 1.35).
 * Why it exists: an older Codebook refuses `library` under `react-scripts-dev` as an unknown key, so a run that declares it takes its own format and is listed there as saved by a newer Codebook. Validated like the format 11 variant (inspections, operations).
 * Read by {@link studyConfigurationSchema}; no earlier format accepts a `library` under this adapter.
 */
const reactScriptsLibraryRepositoryConfigSchema = operationsConfigurationShape
  .extend({
    adapter: z.literal('react-scripts-dev'),
    library: libraryDeclarationSchema,
  })
  .superRefine(validateRetainedStudyConfiguration)
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 15 study retains: the version 3 `expo-web-dev` shape, root (`packageRoot` absent or `"."`) or nested.
 * Why it exists: an older Codebook refuses the adapter value, so every `expo-web-dev` run takes its own format and is listed there as saved by a newer Codebook (DX-16). Validated like the format 11 variant (inspections, operations; {@link validateInspections} also refuses a server participant under `expo-web-dev`).
 * Read by {@link studyConfigurationSchema}; no earlier format accepts this adapter.
 */
const expoWebRepositoryConfigSchema = operationsConfigurationShape
  .extend({ adapter: z.literal('expo-web-dev') })
  .superRefine(validateRetainedStudyConfiguration)
  // A run that declares `apiServer` is saved as format 19 only.
  .refine(
    (configuration) => configuration.apiServer === undefined,
    'Only a study of format 19 keeps an apiServer.',
  )
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 19 study retains: the version 3 `expo-web-dev` shape with a required `apiServer` declaration (API 1.37).
 * Why it exists: an older Codebook refuses `apiServer` as an unknown key, so a run that declares it takes its own format and is listed there as saved by a newer Codebook. Validated like the format 15 variant (inspections, operations, and the `apiServer` folder and stop rules).
 * Read by {@link studyConfigurationSchema}; no earlier format accepts an `apiServer`.
 */
const expoWebApiServerRepositoryConfigSchema = operationsConfigurationShape
  .extend({
    adapter: z.literal('expo-web-dev'),
    apiServer: apiServerDeclarationSchema,
  })
  .superRefine(validateRetainedStudyConfiguration)
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 20 study retains: the version 3 `vite-dev` shape with a required `apiServer` declaration (API 1.38), at the repository root or with a `packageRoot`.
 * Why it exists: an older Codebook refuses `apiServer` under `vite-dev` as an unknown key, so a run that declares it takes its own format and is listed there as saved by a newer Codebook. Validated like the format 19 variant (inspections, operations, and the `apiServer` folder, `proxyPaths` and stop rules); `library` beside it is refused.
 * Read by {@link studyConfigurationSchema}; no earlier format accepts an `apiServer` under this adapter.
 */
const viteApiServerRepositoryConfigSchema = operationsConfigurationShape
  .extend({
    adapter: z.literal('vite-dev'),
    apiServer: apiServerDeclarationSchema,
  })
  .superRefine(validateRetainedStudyConfiguration)
  .refine(declaresNoLibrary, 'A format 20 study declares no library.')
  // A run that declares a press is saved as format 21 only.
  .refine(declaresNoPress, 'Only a study of format 21 keeps a press operation.')
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 23 study retains: the version 3 `static-page` shape, root (`packageRoot` absent or `"."`) or nested, with an optional `library` declaration (API 1.42).
 * Why it exists: an older Codebook refuses the adapter value, so every `static-page` run takes its own format and is listed there as saved by a newer Codebook. Validated like the format 11 variant (inspections, operations; {@link validateInspections} also refuses a server participant).
 * Read by {@link studyConfigurationSchema}; no earlier format accepts this adapter.
 */
const staticPageRepositoryConfigSchema = operationsConfigurationShape
  .extend({ adapter: z.literal('static-page') })
  .superRefine(validateRetainedStudyConfiguration)
  .refine(
    pressKeysAreCanonical,
    'A format 23 study keeps each press key in canonical spelling.',
  )
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 21 study retains: a version 3 configuration that declares at least one press, every press key in canonical spelling.
 * Why it exists: an older Codebook refuses the `press` kind, so a run that declares one takes its own format and is listed there as saved by a newer Codebook.
 * Read by {@link studyConfigurationSchema} as the eleventh member.
 */
const pressRepositoryConfigSchema = operationsRepositoryConfigSchema
  .refine(
    declaresPressOperation,
    'A format 21 study declares a press operation.',
  )
  .refine(
    (configuration) => configuration.adapter !== 'static-page',
    FORMAT_23_ONLY_MESSAGE,
  )
  .refine(
    pressKeysAreCanonical,
    'A format 21 study keeps each press key in canonical spelling.',
  )
  .refine(declaresNoReverseProxy, FORMAT_22_ONLY_MESSAGE)
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * Says whether a declared `reverseProxy.origin` is already in canonical spelling.
 * Called by {@link reverseProxyRepositoryConfigSchema}: a saved format 22 study holds the spelling the start stored.
 * @param configuration - A parsed version 3 configuration.
 * @returns `true` when there is no declaration or the origin equals its canonical form.
 * @example originIsCanonical({ reverseProxy: { origin: 'https://App.Example.test', upstreamPort: 4310 } }) // => false
 */
function originIsCanonical(configuration: {
  reverseProxy?: ReverseProxyDeclaration
}): boolean {
  const parsed =
    configuration.reverseProxy === undefined
      ? undefined
      : parseReverseProxyOrigin(configuration.reverseProxy.origin)
  return (
    parsed === undefined ||
    (parsed.ok && parsed.origin === configuration.reverseProxy?.origin)
  )
}
/**
 * The configuration a format 22 study retains: a version 3 `next-dev-webpack` configuration that declares `reverseProxy`, its origin in canonical spelling.
 * Why it exists: an older Codebook refuses the `reverseProxy` key, so a run that declares it takes its own format and is listed there as saved by a newer Codebook.
 * Read by {@link studyConfigurationSchema} as the twelfth member.
 */
const reverseProxyRepositoryConfigSchema = operationsRepositoryConfigSchema
  .refine(declaresReverseProxy, 'A format 22 study declares a reverseProxy.')
  .refine(
    pressKeysAreCanonical,
    'A format 22 study keeps each press key in canonical spelling.',
  )
  .refine(
    originIsCanonical,
    'A format 22 study keeps the reverseProxy origin in canonical spelling.',
  )
  .refine(declaresNoStopHold, FORMAT_24_ONLY_MESSAGE)
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
/**
 * The configuration a format 24 study retains: a version 3 configuration in which a stop declares `hold`, press keys and a reverse proxy origin in canonical spelling.
 * Why it exists: an older Codebook refuses the `hold` key, so a run that declares it takes its own format and is listed there as saved by a newer Codebook, whatever else it declares.
 * Read by {@link studyConfigurationSchema} as the last member.
 */
const holdRepositoryConfigSchema = operationsRepositoryConfigSchema
  .refine(declaresStopHold, 'A format 24 study declares a stop hold.')
  .refine(declaresNoEntryBrowserStop, FORMAT_25_ONLY_MESSAGE)
  .refine(
    pressKeysAreCanonical,
    'A format 24 study keeps each press key in canonical spelling.',
  )
  .refine(
    originIsCanonical,
    'A format 24 study keeps the reverseProxy origin in canonical spelling.',
  )
/**
 * The configuration a format 25 study retains: a version 3 configuration in which a browser stop declares `afterOperation: 0`, press keys and a reverse proxy origin in canonical spelling.
 * Why it exists: an older Codebook refuses a browser stop at the entry load, so a run that declares one takes its own format and is listed there as saved by a newer Codebook, whatever else it declares (a `hold` included).
 * Read by {@link studyConfigurationSchema} as the last member.
 */
const entryBrowserRepositoryConfigSchema = operationsRepositoryConfigSchema
  .refine(
    declaresEntryBrowserStop,
    'A format 25 study declares a browser stop at the entry load.',
  )
  .refine(
    pressKeysAreCanonical,
    'A format 25 study keeps each press key in canonical spelling.',
  )
  .refine(
    originIsCanonical,
    'A format 25 study keeps the reverseProxy origin in canonical spelling.',
  )
/** Every configuration a saved study can hold: the retained union of formats 3 to 8, the format 9 package-root variant (Next), the format 10 package-root variant (Vite), the format 11 variant (react-scripts), the format 15 variant (Expo web), the format 16 variant (Vite with a library), the format 17 variant (react-scripts with a library) the format 18 variant (Next with a library) the format 19 variant (Expo web with an apiServer) the format 20 variant (Vite with an apiServer) the format 21 variant (a press) the format 22 variant (a reverseProxy) the format 24 variant (a stop hold) the format 25 variant (a browser stop at the entry load) or the configuration of a `laravel-dev` run, which only a study of format 33 may hold ({@link isReadableStudyFormatOfConfiguration}). */
export const studyConfigurationSchema = z.union([
  retainedRepositoryConfigSchema,
  packageRootRepositoryConfigSchema,
  vitePackageRootRepositoryConfigSchema,
  viteLibraryRepositoryConfigSchema,
  reactScriptsRepositoryConfigSchema,
  reactScriptsLibraryRepositoryConfigSchema,
  nextLibraryRepositoryConfigSchema,
  expoWebRepositoryConfigSchema,
  expoWebApiServerRepositoryConfigSchema,
  viteApiServerRepositoryConfigSchema,
  pressRepositoryConfigSchema,
  reverseProxyRepositoryConfigSchema,
  staticPageRepositoryConfigSchema,
  holdRepositoryConfigSchema,
  entryBrowserRepositoryConfigSchema,
  laravelRepositoryConfigSchema,
])
export type RepositoryConfiguration = z.infer<typeof repositoryConfigSchema>
/** Any configuration a run seals or a saved study holds. */
export type RetainedRepositoryConfiguration =
  | RepositoryConfiguration
  | z.infer<typeof crossRuntimeRepositoryConfigSchema>
  | VersionThreeConfiguration
/** The configuration of a `laravel-dev` run, as its servers read it. */
export type LaravelConfiguration = z.infer<typeof laravelConfigurationShape>
/** Any version 3 configuration, a `laravel-dev` one included; `adapter` tells them apart. */
export type OperationsRepositoryConfiguration = VersionThreeConfiguration
export type RepositoryOperation = z.infer<typeof repositoryOperationSchema>
export type RepositoryInspection = z.infer<typeof repositoryInspectionSchema>
export type RepositoryCondition = z.infer<typeof repositoryConditionSchema>
export type ConfiguredDomFailure = z.infer<typeof configuredDomFailureSchema>
