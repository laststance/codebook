import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  RUST_BIN_ARG_MAX_CHARS,
  RUST_BIN_ARGS_MAX_BYTES,
  RUST_BIN_MAX_ARGS,
  RUST_CARGO_OPTIONS_API,
} from './constants'
import { nodePackageFolderSchema } from './nodeLaunchSchemas'
import { repositoryBookSelectionSchema } from './repositoryConfigSchemas'
import {
  addCargoFeatureIssues,
  type CargoFeatureSelection,
  rustCargoOptionFields,
} from './rustCargoOptionSchemas'
import {
  cargoNameSchema,
  rustAdditionalStopSchema,
  rustStopInspectionsSchema,
  rustStopSchema,
} from './rustTestConfigSchemas'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** Cargo `[[bin]]` target name: alphanumeric or `_` start (e.g. `_cli`), ASCII identifier plus `-` / `_`, never leading `-`. */
export const CARGO_BIN_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/

/** Strictly validates one Cargo `[[bin]]` target name, allowing leading `_` while forbidding leading `-`. */
const cargoBinNameSchema = z
  .string()
  .regex(
    CARGO_BIN_NAME_PATTERN,
    'Use a Cargo binary target name of letters, digits, "_" or "-", never starting with "-".',
  )

/** Matches ASCII control characters (including NUL, CR, LF, ESC) disallowed in CLI arguments. */
const DISALLOWED_ARG_CONTROL_CHARS = /[\x00-\x1f\x7f]/

/** One bounded CLI argument passed directly to the Rust binary (never through a shell). */
const rustBinArgSchema = z
  .string()
  .max(
    RUST_BIN_ARG_MAX_CHARS,
    `Each CLI argument may hold at most ${RUST_BIN_ARG_MAX_CHARS} characters.`,
  )
  .refine(
    (value) => !DISALLOWED_ARG_CONTROL_CHARS.test(value),
    'CLI arguments cannot contain NUL or ASCII control characters.',
  )

/** Repository-relative working folder for a Rust binary run (`"."` for the repository root). */
const rustBinCwdSchema = nodePackageFolderSchema
  .default('.')
  .describe(
    'Working directory for the Rust binary, relative to the repository root: "." or a folder inside the workspace such as "packages/app".',
  )

/** Adds cross-field validation rules for a `rust-bin` declaration: one target, required value inspections, the Cargo features, total argument bytes, and overall configuration byte cap. */
function addRustBinConfigurationIssues(
  configuration: CargoFeatureSelection & {
    bin?: string
    example?: string
    args?: readonly string[]
    inspections: Parameters<typeof addStopInspectionIssues>[0]['inspections']
    additionalStops?: Parameters<
      typeof addStopInspectionIssues
    >[0]['additionalStops']
  },
  context: z.RefinementCtx,
): void {
  addStopInspectionIssues(configuration, context)
  addCargoFeatureIssues(configuration, context)
  if (configuration.bin !== undefined && configuration.example !== undefined)
    context.addIssue({
      code: 'custom',
      path: ['example'],
      message: 'A run has one target: declare either bin or example.',
    })
  const totalArgBytes = (configuration.args ?? []).reduce(
    (sum, arg) => sum + Buffer.byteLength(arg, 'utf8'),
    0,
  )
  if (totalArgBytes > RUST_BIN_ARGS_MAX_BYTES)
    context.addIssue({
      code: 'custom',
      path: ['args'],
      message: `CLI arguments exceed ${RUST_BIN_ARGS_MAX_BYTES} bytes in total.`,
    })
  if (
    Buffer.byteLength(JSON.stringify(configuration)) >
    REPOSITORY_CONFIG_LIMIT_BYTES
  )
    context.addIssue({
      code: 'custom',
      message: `Rust binary configuration exceeds ${REPOSITORY_CONFIG_LIMIT_BYTES} bytes.`,
    })
}

/**
 * Bounds a repository-local Rust binary run (`profile: "rust-bin"`, `adapter: "cargo-bin"`) before Cargo inspects metadata, asks the learner to confirm, compiles, or launches `codebook-lldb`.
 *
 * Why it exists: strictly validates Cargo package/bin names, bounded CLI arguments without control chars, workspace-relative working folder, and `.rs` source stops up front so no arbitrary command, flag injection, or non-repository path reaches Cargo or LLDB.
 * Called by `StudyService` when starting a `rust-bin` run and by `planRustBinExecution`.
 *
 * @example
 * ```ts
 * rustBinConfigSchema.parse({
 *   version: 1,
 *   adapter: 'cargo-bin',
 *   book,
 *   package: 'fallow-cli',
 *   bin: 'fallow',
 *   args: ['list', '--format', 'json'],
 *   cwd: '.',
 *   source,
 *   inspections,
 * })
 * ```
 */
export const rustBinConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .literal('cargo-bin')
      .describe(
        'The Rust binary runner: "cargo-bin" builds one workspace `[[bin]]` target with `cargo build --package <pkg> --bin <name> --message-format=json` and runs it once under Codebook\'s owned `codebook-lldb` debugger after learner confirmation.',
      ),
    book: repositoryBookSelectionSchema,
    package: cargoNameSchema
      .optional()
      .describe(
        'Optional Cargo workspace package name (`--package <name>`). Inferred uniquely when omitted if the workspace or named binary identifies one member package.',
      ),
    bin: cargoBinNameSchema
      .optional()
      .describe(
        'Optional Cargo `[[bin]]` target name (`--bin <name>`). Inferred uniquely when omitted if the selected package or workspace has exactly one binary target.',
      ),
    example: cargoBinNameSchema
      .optional()
      .describe(
        `Cargo example to run instead of a binary (\`cargo run --example <name>\`), such as "parser" for \`examples/parser.rs\`; never inferred (API ${RUST_CARGO_OPTIONS_API}).`,
      ),
    ...rustCargoOptionFields,
    args: z
      .array(rustBinArgSchema)
      .max(
        RUST_BIN_MAX_ARGS,
        `Declare at most ${RUST_BIN_MAX_ARGS} CLI arguments.`,
      )
      .default([])
      .describe(
        'Bounded CLI arguments passed verbatim to the binary (never through a shell); empty array when omitted. Raw argument values stay in memory and are omitted from persisted replay headers.',
      ),
    cwd: rustBinCwdSchema,
    source: rustStopSchema,
    inspections: rustStopInspectionsSchema,
    additionalStops: z
      .array(rustAdditionalStopSchema)
      .max(CONFIGURED_OBSERVATION_LIMIT - 1)
      .optional(),
  })
  .superRefine(addRustBinConfigurationIssues)

export type RustBinConfiguration = z.infer<typeof rustBinConfigSchema>
