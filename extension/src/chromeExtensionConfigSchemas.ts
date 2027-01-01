import { posix } from 'node:path'

import { z } from 'zod'

import type {
  ExtensionBrowserContext,
  ExtensionSeedBookmark,
} from './chromeExtensionContracts'
import { extensionServerSchema } from './chromeExtensionServerSchema'
import {
  BROWSER_PAGE_EXTENSIONS,
  CHROME_EXTENSION_ADAPTERS,
  EXTENSION_BUILD_ARGUMENT_LIMIT,
  EXTENSION_BUILD_ARGUMENT_LIMIT_CHARS,
  EXTENSION_ACKNOWLEDGED_PERMISSION_LIMIT,
  EXTENSION_ACKNOWLEDGED_PERMISSION_LIMIT_CHARS,
  EXTENSION_CLICK_LIMIT,
  LEARNER_LANGUAGE_NOTE,
  EXTENSION_CLICK_TITLE_LIMIT_CHARS,
  EXTENSION_SEED_METHOD_LIMIT_CHARS,
  EXTENSION_SEED_SECRET_LIMIT,
  EXTENSION_SEED_TITLE_LIMIT_CHARS,
  EXTENSION_SEED_URL_LIMIT_CHARS,
  EXTENSION_SERVER_CONTEXT,
  EXTENSION_STOP_LIMIT,
  EXTENSION_TAB_TITLE_LIMIT_CHARS,
  PRESS_KEY_LIMIT_CHARS,
  REPOSITORY_PATH_LIMIT_CHARS,
  REPOSITORY_STORAGE_KEY_LIMIT_CHARS,
} from './constants'
import {
  literalSchema,
  repositoryBookSelectionSchema,
  repositoryInputsSchema,
  selectorSchema,
} from './repositoryConfigSchemas'
import { addContentScriptConfigIssues } from './utils/addContentScriptConfigIssues'
import { addExtensionBuildIssues } from './utils/addExtensionBuildIssues'
import { addExtensionSeedIssues } from './utils/addExtensionSeedIssues'
import { addExtensionServerIssues } from './utils/addExtensionServerIssues'
import { addOpeningOnlyIssues } from './utils/addOpeningOnlyIssues'
import { addPopupTabIssues } from './utils/addPopupTabIssues'
import { addPopupViewportIssues } from './utils/addPopupViewportIssues'
import { parsePressKey } from './utils/pressKey'
import { splitExtensionPageAddress } from './utils/splitExtensionPageAddress'
import { viewportDeclarationSchema } from './viewportDeclarationSchema'

/** A repository-relative or extension-relative path; confinement is checked against the real file system by {@link resolveChromeExtensionRun}, so `..` and absolute paths get its worded refusal rather than a pattern error. */
const extensionPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_PATH_LIMIT_CHARS)
  .regex(/^[^\x00-\x1f\x7f]+$/)

const seedNodeSchema: z.ZodType<ExtensionSeedBookmark> = z.lazy(() =>
  z.strictObject({
    title: z.string().max(EXTENSION_SEED_TITLE_LIMIT_CHARS),
    url: z.string().max(EXTENSION_SEED_URL_LIMIT_CHARS).optional(),
    children: z.array(seedNodeSchema).optional(),
  }),
)

/** What every action declares, whatever its kind. */
const actionCommonShape = {
  title: z
    .string()
    .min(1)
    .max(EXTENSION_CLICK_TITLE_LIMIT_CHARS)
    .describe(LEARNER_LANGUAGE_NOTE),
  dialog: z.enum(['accept', 'dismiss']).optional(),
}

/** The key of a `press` action, spelled as a page run's press spells it (`Enter`, `Control+k`); a spelling no key has is refused with its own sentence. */
const pressKeySchema = z
  .string()
  .min(1)
  .max(PRESS_KEY_LIMIT_CHARS)
  .superRefine((key, context) => {
    const parsed = parsePressKey(key)
    if (!parsed.ok)
      context.addIssue({ code: 'custom', message: parsed.message })
  })

/** One action: a pointer click (the kind when none is named), a right click, a drag, one of the page run's operations with its own field shapes, the extension's button in the toolbar, or a reload of the host page. */
const clickSchema = z.union([
  z.strictObject({
    ...actionCommonShape,
    selector: selectorSchema,
    kind: z.enum(['click', 'dblclick']).default('click'),
    inputs: repositoryInputsSchema.optional(),
  }),
  z.strictObject({
    ...actionCommonShape,
    kind: z.literal('contextmenu'),
    selector: selectorSchema,
  }),
  z.strictObject({
    ...actionCommonShape,
    kind: z.literal('drag'),
    selector: selectorSchema,
    /** The element on which the dragged one is let go. */
    to: selectorSchema,
  }),
  z.strictObject({
    ...actionCommonShape,
    kind: z.literal('text'),
    selector: selectorSchema,
    text: literalSchema,
  }),
  z.strictObject({
    ...actionCommonShape,
    kind: z.literal('choose'),
    selector: selectorSchema,
    value: literalSchema,
  }),
  z.strictObject({
    ...actionCommonShape,
    kind: z.literal('press'),
    key: pressKeySchema,
    selector: selectorSchema.optional(),
  }),
  z.strictObject({ ...actionCommonShape, kind: z.literal('toolbar') }),
  z.strictObject({ ...actionCommonShape, kind: z.literal('reload') }),
])

/** What the `project-build` adapter builds: the folder Chrome loads afterwards, relative to `extensionRoot`, and the script of its package.json that writes it (left out: the folder is loaded as the last build left it). */
const buildSchema = z
  .strictObject({
    folder: extensionPathSchema,
    script: z.string().min(1).max(REPOSITORY_PATH_LIMIT_CHARS).optional(),
    arguments: z
      .array(z.string().min(1).max(EXTENSION_BUILD_ARGUMENT_LIMIT_CHARS))
      .max(EXTENSION_BUILD_ARGUMENT_LIMIT)
      .optional(),
  })
  .refine(
    (build) => build.arguments === undefined || build.script !== undefined,
    { path: ['arguments'], message: 'arguments need the script they go to' },
  )

/** One `chrome.*` call of the seed, its name dotted as the extension's own code writes it. */
const seedCallSchema = z.strictObject({
  method: z
    .string()
    .max(EXTENSION_SEED_METHOD_LIMIT_CHARS)
    .regex(
      /^chrome(?:\.[A-Za-z][A-Za-z0-9]*){2,}$/,
      'expected a chrome.* function such as chrome.tabs.create',
    ),
  arguments: z.array(z.json()).default([]),
})

const stopSchema = z.strictObject({
  path: extensionPathSchema,
  line: z.number().int().positive(),
  context: z.enum([
    'page',
    'service-worker',
    'content-script',
    EXTENSION_SERVER_CONTEXT,
  ]),
  /** The operation whose code the stop is in, 0 for the opening; left out, any operation from the first click on. */
  afterClick: z.number().int().min(0).max(EXTENSION_CLICK_LIMIT).optional(),
})

const seedSchema = z
  .strictObject({
    bookmarks: z.array(seedNodeSchema).optional(),
    storage: z.record(z.string(), z.json()).optional(),
    calls: z.array(seedCallSchema).optional(),
    /** Keys of `chrome.storage.local` whose values the learner types in the editor; the chat never sees them. */
    secrets: z
      .array(z.string().min(1).max(REPOSITORY_STORAGE_KEY_LIMIT_CHARS))
      .min(1)
      .max(EXTENSION_SEED_SECRET_LIMIT)
      .optional(),
  })
  .superRefine(addExtensionSeedIssues)

/** A page of the repository that Codebook serves to the test browser from this computer. */
const servedPagePathSchema = extensionPathSchema.refine(
  (path) => path.endsWith('.html'),
  'expected an .html file inside the repository',
)

/** A page of the extension, with its query and fragment. */
const extensionPageSchema = extensionPathSchema.refine(
  (address) => splitExtensionPageAddress(address).path.endsWith('.html'),
  'expected an .html file under the extension root',
)

const surfaceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('popup'),
    /** The popup that the extension sets itself, by the page in front for example; the manifest's when left out. */
    path: extensionPageSchema.optional(),
  }),
  z.strictObject({ kind: z.literal('page'), path: extensionPageSchema }),
  z.strictObject({
    kind: z.literal('content-script'),
    pagePath: servedPagePathSchema.optional(),
  }),
])

/** The page in the tab that a popup opens over: a file of the repository that a browser shows, or one that Codebook makes with the title. */
const popupTabSchema = z.strictObject({
  pagePath: extensionPathSchema
    .refine(
      (address) =>
        BROWSER_PAGE_EXTENSIONS.includes(
          posix
            .extname(
              splitExtensionPageAddress(address, BROWSER_PAGE_EXTENSIONS).path,
            )
            .toLowerCase(),
        ),
      `expected a file inside the repository that a browser shows: ${BROWSER_PAGE_EXTENSIONS.join(', ')}`,
    )
    .optional(),
  title: z.string().min(1).max(EXTENSION_TAB_TITLE_LIMIT_CHARS).optional(),
})

const observeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), selector: selectorSchema }),
  z.strictObject({
    kind: z.literal('storage'),
    key: z.string().min(1).max(REPOSITORY_STORAGE_KEY_LIMIT_CHARS),
  }),
  z.strictObject({ kind: z.literal('popup') }),
])

/**
 * Bounds one chrome-extension run before anything launches: the shared book object, the adapter (`chrome-mv3-unpacked`, or `wxt-build` and `project-build`, where `extensionRoot` is the project's folder and each stop path a source file relative to it, never in `node_modules`), the extension folder, what `project-build` builds, the surface (popup, one extension page, or a local `content-script` host page), the page that a popup opens over, the size of any other page, up to {@link EXTENSION_CLICK_LIMIT} declared actions (none for a question about the opening alone), an optional seed, 1 to {@link EXTENSION_STOP_LIMIT} stops (`page`, `content-script`, `service-worker`, or `api-server` in the extension's own server), that server, and what to observe.
 * Unknown keys are refused, so an `inspections` key fails. Path confinement and file checks are made later by {@link resolveChromeExtensionRun}.
 * Parsed by {@link parseChromeExtensionConfiguration}; its issues are worded by {@link describeChromeExtensionConfigurationIssues}.
 * @example
 * chromeExtensionConfigSchema.parse({ version: 1, adapter: 'chrome-mv3-unpacked', book, extensionRoot: 'ext', surface: { kind: 'popup' }, clicks: [{ title: 'Add', selector: '#add' }], stops: [{ path: 'popup.js', line: 3, context: 'page' }], observe: { kind: 'popup' } })
 */
export const chromeExtensionConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z.enum(CHROME_EXTENSION_ADAPTERS),
    book: repositoryBookSelectionSchema,
    extensionRoot: extensionPathSchema,
    build: buildSchema.optional(),
    surface: surfaceSchema,
    tab: popupTabSchema.optional(),
    viewport: viewportDeclarationSchema.optional(),
    // None for a question about the opening alone; {@link addOpeningOnlyIssues} checks the stops then.
    clicks: z.array(clickSchema).max(EXTENSION_CLICK_LIMIT).default([]),
    seed: seedSchema.default({}),
    apiServer: extensionServerSchema.optional(),
    stops: z.array(stopSchema).min(1).max(EXTENSION_STOP_LIMIT),
    observe: observeSchema,
    acknowledgedPermissions: z
      .array(
        z.string().min(1).max(EXTENSION_ACKNOWLEDGED_PERMISSION_LIMIT_CHARS),
      )
      .max(EXTENSION_ACKNOWLEDGED_PERMISSION_LIMIT)
      .optional(),
  })
  .superRefine(addExtensionBuildIssues)
  .superRefine(addContentScriptConfigIssues)
  .superRefine(addPopupTabIssues)
  .superRefine(addPopupViewportIssues)
  .superRefine(addOpeningOnlyIssues)
  .superRefine(addExtensionServerIssues)

export type ChromeExtensionConfiguration = z.infer<
  typeof chromeExtensionConfigSchema
>

/** One declared stop that the test browser runs, not the extension's own server. */
export type DeclaredBrowserStop =
  ChromeExtensionConfiguration['stops'][number] & {
    context: ExtensionBrowserContext
  }
