import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
} from './constants'
import { nodeTestStopSchema } from './nodeTestConfigSchemas'
import {
  nodeTestStopInspectionsSchema,
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
} from './repositoryConfigSchemas'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** Maximum length of a Rust test path (`module::submod::test_name`) accepted in a configuration. */
const RUST_TEST_NAME_LIMIT_CHARS = 240

/** Cargo package or target name: alphanumeric start, ASCII identifier plus `-` / `_`, never leading `-`. */
export const CARGO_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Exact Rust test path accepted by `libtest --exact`: non-empty, no whitespace, no control chars, no leading `-`. */
const RUST_TEST_NAME_PATTERN = /^[^-\s\x00-\x1f\x7f][^\s\x00-\x1f\x7f]*$/

const cargoNameSchema = z
  .string()
  .regex(
    CARGO_NAME_PATTERN,
    'Use a Cargo package or target name of letters, digits, "_" or "-", never starting with "-".',
  )

const rustSourcePathSchema = repositoryPathSchema
  .refine(
    (path) => path.endsWith('.rs'),
    'Select a Rust source file ending with ".rs".',
  )
  .refine(
    (path) => !path.startsWith('-'),
    'A Rust source file path cannot begin with "-".',
  )

const rustStopSchema = repositorySourceStopSchema.extend({
  path: rustSourcePathSchema,
})

/** What a chat reads about the inspections of a Rust stop, in the `codebook://help/rust-test` schema: what the paused Rust function can give, and no JavaScript callback advice. */
const RUST_INSPECTIONS_DESCRIPTION =
  'Every stop needs at least one inspection with mode "value" and required true, of a value the paused function holds in its locals or arguments; type inspections may be added beside it, and a stop cannot consist of type inspections only. A required value is read when the debugger pauses, before the stop\'s line runs, so a binding that the stop\'s own line declares has no value there; require a value that already exists before that line, or declare the stop on a later line. A number, a `String`, a `&str`, an `Option` or a field of a struct (as `config.name`) reads as its value; a whole array, slice or struct can read as a size or an address, so require one of its fields instead.'

/** The inspections of one Rust stop: the node-test validation unchanged, with {@link RUST_INSPECTIONS_DESCRIPTION}; both `inspections` fields of the declaration (the first stop's and each additional stop's) are this schema. */
const rustStopInspectionsSchema = nodeTestStopInspectionsSchema.describe(
  RUST_INSPECTIONS_DESCRIPTION,
)

const rustAdditionalStopSchema = nodeTestStopSchema.extend({
  path: rustSourcePathSchema,
  inspections: rustStopInspectionsSchema,
})

/** Optional Cargo target selector disambiguating a file compiled by multiple targets (`lib`, `bin`, or integration `test`). */
const rustTargetSelectorSchema = z
  .strictObject({
    kind: z.enum(['lib', 'bin', 'test']),
    name: cargoNameSchema.optional(),
  })
  .superRefine((target, context) => {
    if (target.kind !== 'lib' && !target.name)
      context.addIssue({
        code: 'custom',
        path: ['name'],
        message: `Target kind "${target.kind}" requires its Cargo target name.`,
      })
  })

/**
 * Bounds a repository-local Rust crate test run (`profile: "rust-test"`, `adapter: "cargo-test"`) before Cargo compiles or `codebook-lldb` launches anything.
 *
 * Why it exists: every Cargo flag (`--package`, `--lib`/`--bin`/`--test`), file path, test path, and source stop is strictly validated up front so no arbitrary command, flag, or non-repository source enters the build or debugger.
 * Called by `StudyService` when starting a `rust-test` run and by `planRustTestExecution`.
 *
 * @example
 * ```ts
 * rustTestConfigSchema.parse({
 *   version: 1,
 *   adapter: 'cargo-test',
 *   book,
 *   testFile: 'crates/core/src/lib.rs',
 *   testHash,
 *   testName: 'tests::parses_config',
 *   source,
 *   inspections,
 * })
 * ```
 */
export const rustTestConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .literal('cargo-test')
      .describe(
        'The Rust test runner: "cargo-test" builds the targeted Cargo test binary with `cargo test --no-run --message-format=json` and runs the single declared test under Codebook\'s owned `codebook-lldb` debugger.',
      ),
    book: repositoryBookSelectionSchema,
    package: cargoNameSchema
      .optional()
      .describe(
        'Optional Cargo workspace package name (`--package <name>`). Inferred uniquely from `testFile` and `cargo metadata` when omitted.',
      ),
    target: rustTargetSelectorSchema
      .optional()
      .describe(
        'Optional Cargo target selector (`{ kind: "lib" }` or `{ kind: "bin" | "test", name }`). Required only when `testFile` can belong to more than one target in its package.',
      ),
    testFile: rustSourcePathSchema.describe(
      'Repository-relative `.rs` file defining the Rust test (unit test inside `src/` or integration test inside `tests/`).',
    ),
    testHash: repositoryHashSchema,
    testName: z
      .string()
      .min(1)
      .max(RUST_TEST_NAME_LIMIT_CHARS)
      .regex(
        RUST_TEST_NAME_PATTERN,
        'Provide the exact Rust test path reported by `--list --format terse` (for example `tests::summarizes_order`), with no whitespace or leading "-".',
      ),
    source: rustStopSchema,
    inspections: rustStopInspectionsSchema,
    additionalStops: z
      .array(rustAdditionalStopSchema)
      .max(CONFIGURED_OBSERVATION_LIMIT - 1)
      .optional(),
  })
  .superRefine((configuration, context) => {
    addStopInspectionIssues(configuration, context)
    if (
      Buffer.byteLength(JSON.stringify(configuration)) >
      REPOSITORY_CONFIG_LIMIT_BYTES
    )
      context.addIssue({
        code: 'custom',
        message: `Rust test configuration exceeds ${REPOSITORY_CONFIG_LIMIT_BYTES} bytes.`,
      })
  })

export type RustTestConfiguration = z.infer<typeof rustTestConfigSchema>
export type RustTargetSelector = z.infer<typeof rustTargetSelectorSchema>
