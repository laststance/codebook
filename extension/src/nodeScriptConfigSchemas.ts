import { z } from 'zod'

import {
  LIBRARY_WITH_NODE_OPTIONS_MESSAGE,
  REPOSITORY_CONFIG_LIMIT_BYTES,
} from './constants'
import { libraryDeclarationSchema } from './libraryDeclarationSchema'
import {
  addNodeOptionsLoaderIssue,
  nodeScriptLoaderSchema,
} from './nodeLaunchSchemas'
import { nodeOptionsSchema } from './nodeOptionsSchema'
import {
  NODE_SCRIPT_ARG_MAX_CHARS,
  NODE_SCRIPT_ARGS_MAX_BYTES,
  NODE_SCRIPT_MAX_ARGS,
} from './nodeScriptArgsConstants'
import {
  nodeAdditionalStopsSchema,
  nodeEntrySchema,
  nodePackageRootSchema,
  withDefaultNodeLoader,
} from './nodeServerConfigSchemas'
import {
  nodeTestStopInspectionsSchema,
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
} from './repositoryConfigSchemas'
import { sha256 } from './runtimeSupport/utils/sha256'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** Matches ASCII control characters (including NUL, CR, LF, ESC) disallowed in `node-script` CLI arguments. */
const DISALLOWED_ARG_CONTROL_CHARS = /[\x00-\x1f\x7f]/

/** Matches an unpaired UTF-16 high or low surrogate that Node's `spawn` would silently replace with U+FFFD during UTF-8 conversion. */
const UNPAIRED_UTF16_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** One bounded CLI argument passed verbatim to the script after the verified entry file (never through a shell); a `bash-script` declaration takes the same. */
export const nodeScriptArgSchema = z
  .string()
  .max(
    NODE_SCRIPT_ARG_MAX_CHARS,
    `Each CLI argument may hold at most ${NODE_SCRIPT_ARG_MAX_CHARS} characters.`,
  )
  .refine(
    (value) => !DISALLOWED_ARG_CONTROL_CHARS.test(value),
    'CLI arguments cannot contain NUL or ASCII control characters.',
  )
  .refine(
    (value) => !UNPAIRED_UTF16_SURROGATE.test(value),
    'CLI arguments cannot contain unpaired UTF-16 surrogates.',
  )

/** Returns the combined UTF-8 byte length of declared script CLI arguments; {@link nodeScriptConfigSchema} and {@link bashScriptConfigSchema} bound it. */
export function argsUtf8ByteLength(
  args: readonly string[] | undefined,
): number {
  let bytes = 0
  for (const arg of args ?? []) bytes += Buffer.byteLength(arg, 'utf8')
  return bytes
}

/**
 * Refuses `library` together with `nodeOptions`.
 *
 * Why it exists: a run with `library` says whether the script ran on the checked-out build, from what the library's hook sees. A declared `--import` module or a module mock can load another copy past that hook, and `--conditions` and `--no-experimental-require-module` change which file of the library a specifier leads to, so Codebook could not say which copy ran. Called by {@link addNodeScriptConfigurationIssues}.
 * @param configuration - The parsed script declaration.
 * @param context - The refinement context.
 * @example addLibraryNodeOptionsIssue({ library: { packageRoot: 'packages/lib' }, nodeOptions: { imports: ['tsx'] } }, context) // adds an issue at ['nodeOptions']
 */
function addLibraryNodeOptionsIssue(
  configuration: { library?: unknown; nodeOptions?: unknown },
  context: z.RefinementCtx,
): void {
  if (
    configuration.library !== undefined &&
    configuration.nodeOptions !== undefined
  )
    context.addIssue({
      code: 'custom',
      path: ['nodeOptions'],
      message: LIBRARY_WITH_NODE_OPTIONS_MESSAGE,
    })
}

/**
 * Adds cross-field validation rules for a `node-script` declaration: required value inspections, total argument UTF-8 byte bound, and overall configuration byte cap.
 *
 * Why separate from `addNodeRunConfigurationIssues`: `node-script` permits explicit `loader: "node"` on `.ts`/`.mts`/`.cts` via Node 24+ native type stripping while `node-server` and `apiServer` continue refusing it.
 * Called from the `superRefine` of {@link nodeScriptConfigSchema}.
 *
 * @param configuration - Parsed script declaration before loader defaulting.
 * @param context - Zod refinement context receiving validation issues.
 */
function addNodeScriptConfigurationIssues(
  configuration: Parameters<typeof addStopInspectionIssues>[0] & {
    args?: readonly string[]
    loader?: 'tsx' | 'node' | 'bun'
    library?: unknown
    nodeOptions?: unknown
  },
  context: z.RefinementCtx,
): void {
  // Every requested stop needs a concrete value; type-only output cannot prove runtime state.
  addStopInspectionIssues(configuration, context)
  addNodeOptionsLoaderIssue(configuration, context)
  // `library` redirects imports via Node's `--import` `module.registerHooks`, which Bun does not support.
  if (configuration.loader === 'bun' && configuration.library !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['library'],
      message:
        'library cannot be combined with loader "bun": the library route uses Node module hooks; omit library for Bun workspace scripts.',
    })
  }
  addLibraryNodeOptionsIssue(configuration, context)
  if (argsUtf8ByteLength(configuration.args) > NODE_SCRIPT_ARGS_MAX_BYTES) {
    context.addIssue({
      code: 'custom',
      path: ['args'],
      message: `Total script CLI arguments exceed ${NODE_SCRIPT_ARGS_MAX_BYTES} bytes.`,
    })
  }
  if (
    Buffer.byteLength(JSON.stringify(configuration)) >
    REPOSITORY_CONFIG_LIMIT_BYTES
  ) {
    context.addIssue({
      code: 'custom',
      message: `expected a configuration of at most ${REPOSITORY_CONFIG_LIMIT_BYTES} bytes.`,
    })
  }
}

/**
 * Bounds one Node or Bun script run before anything is spawned: the repository's own script entry (run once by Node 24+ through `tsx` or native `loader: "node"`, or on Bun 1.5.0+ with explicit `loader: "bun"`), optional bounded script CLI `args`, optional checked-out `library` (Node/tsx only; refused with `loader: "bun"` and with `nodeOptions`), and the stops with their inspections.
 * No port, request, environment or free runtime option can be declared, so the strict schema refuses them: Codebook starts only `node --require <Codebook's baseline switch> [declared flags and conditions] [--import <the repository's tsx>] [--import <library hook> | --import <declared module>...] <entry> [args...]` ({@link nodeOptionsSchema}) or `bun --no-install --preload <script-bootstrap> <entry> [args...]` in `packageRoot` with `shell: false`.
 * The loader defaults from the entry's extension (TypeScript → `tsx`, JavaScript → `node`); explicit `loader: "node"` is accepted on `.ts`/`.mts`/`.cts` (Node 24+ native erasable TypeScript), explicit `loader: "bun"` is accepted on JS/TS entries without `library`, and entries beginning with `-` stay refused.
 * Parsed by the node-script start.
 *
 * @example
 * ```ts
 * nodeScriptConfigSchema.parse({ version: 1, adapter: 'node-script', book, entry: 'check.mjs', source, inspections })
 * // => { ..., packageRoot: '.', loader: 'node', ... }
 * ```
 */
export const nodeScriptConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z.literal('node-script'),
    book: repositoryBookSelectionSchema,
    packageRoot: nodePackageRootSchema,
    entry: nodeEntrySchema.describe(
      'The script file node or bun runs once, relative to packageRoot, exactly as its package runs it (for example "scripts/report.mjs").',
    ),
    loader: nodeScriptLoaderSchema,
    args: z
      .array(nodeScriptArgSchema)
      .max(
        NODE_SCRIPT_MAX_ARGS,
        `Declare at most ${NODE_SCRIPT_MAX_ARGS} CLI arguments.`,
      )
      .optional()
      .describe(
        'Optional bounded CLI arguments passed verbatim after the entry file (never through a shell; at most 32 strings, 1,024 chars each, 8,192 UTF-8 bytes total, no NUL or ASCII control characters). Raw argument values stay in memory and are omitted from persisted replay headers and the start journal.',
      ),
    nodeOptions: nodeOptionsSchema.optional(),
    library: libraryDeclarationSchema.optional(),
    source: repositorySourceStopSchema,
    inspections: nodeTestStopInspectionsSchema,
    additionalStops: nodeAdditionalStopsSchema,
  })
  .superRefine(addNodeScriptConfigurationIssues)
  .transform(withDefaultNodeLoader)

export type NodeScriptConfiguration = z.infer<typeof nodeScriptConfigSchema>

/**
 * Removes raw CLI `args` from a `node-script` configuration before publishing it in a public manifest resource, keeping only `argCount` when non-empty.
 *
 * Why it exists: raw CLI argument values stay strictly in memory for the live launch and must never leak into `codebook://runs/<id>/manifest` or persisted files (matching `rust-bin`'s privacy contract).
 * Called by {@link publicNodeScriptConfigurationHash} and `readResource` for `node-script` manifests.
 *
 * @param configuration - Strictly parsed `node-script` declaration.
 * @returns Declaration without raw `args`, carrying `argCount` when at least one argument was declared.
 * @example
 * ```ts
 * sanitizeNodeScriptConfigurationForManifest(config).argCount // => 2
 * ```
 */
export function sanitizeNodeScriptConfigurationForManifest(
  configuration: NodeScriptConfiguration,
): Omit<NodeScriptConfiguration, 'args'> & { argCount?: number } {
  const { args, ...safeConfig } = configuration
  return args && args.length > 0
    ? { ...safeConfig, argCount: args.length }
    : safeConfig
}

/**
 * Computes the public `configurationHash` of a `node-script` declaration without hashing raw CLI `args` values (replacing non-empty `args` with `argCount`), preventing offline dictionary guessing of low-entropy sensitive CLI arguments.
 *
 * Why it exists: matches and hardens Cycle 0180's `rust-bin` privacy contract while preserving exact byte-for-byte hashes for existing declarations without `args`.
 * Called by `prepareNodeScriptStudy` when pinning a `node-script` run.
 *
 * @param configuration - Strictly parsed `node-script` declaration.
 * @returns 64-hex SHA-256 digest over the non-argument declaration fields (plus `argCount` when non-empty).
 * @example
 * ```ts
 * publicNodeScriptConfigurationHash(configWithArgs) // => 64-hex sha256 independent of raw arg values
 * ```
 */
export function publicNodeScriptConfigurationHash(
  configuration: NodeScriptConfiguration,
): string {
  return sha256(
    JSON.stringify(sanitizeNodeScriptConfigurationForManifest(configuration)),
  )
}
