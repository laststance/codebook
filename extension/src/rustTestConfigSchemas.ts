import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_INSPECTION_PATH_LIMIT_CHARS,
  REPOSITORY_INSPECTION_SEGMENT_LIMIT,
  RUST_TEST_NAME_LIMIT_CHARS,
} from './constants'
import { nodeTestStopSchema } from './nodeTestConfigSchemas'
import {
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
} from './repositoryConfigSchemas'
import { repositoryHashSchema, repositoryPathSchema } from './sourceSchemas'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** Cargo package or target name: alphanumeric start, ASCII identifier plus `-` / `_`, never leading `-`. */
export const CARGO_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Exact Rust test path accepted by `libtest --exact`: non-empty, no whitespace, no control chars, no leading `-`. */
const RUST_TEST_NAME_PATTERN = /^[^-\s\x00-\x1f\x7f][^\s\x00-\x1f\x7f]*$/

export const cargoNameSchema = z
  .string()
  .regex(
    CARGO_NAME_PATTERN,
    'Use a Cargo package or target name of letters, digits, "_" or "-", never starting with "-".',
  )

export const rustSourcePathSchema = repositoryPathSchema
  .refine(
    (path) => path.endsWith('.rs'),
    'Select a Rust source file ending with ".rs".',
  )
  .refine(
    (path) => !path.startsWith('-'),
    'A Rust source file path cannot begin with "-".',
  )

export const rustStopSchema = repositorySourceStopSchema.extend({
  path: rustSourcePathSchema,
})

/** What a chat reads about the inspections of a Rust stop, in the `codebook://help/rust-test` schema: what the paused Rust function can give, and no JavaScript callback advice. */
const RUST_INSPECTIONS_DESCRIPTION =
  'Every stop needs at least one inspection with mode "value" and required true, of a value the paused function holds in its locals or arguments; type inspections may be added beside it, and a stop cannot consist of type inspections only. A required value is read when the debugger pauses, before the stop\'s line runs, so a binding that the stop\'s own line declares has no value there; require a value that already exists before that line, or declare the stop on a later line. A number, a `String`, a `&str`, an `Option` or a field of a struct (as `config.name`) reads as its value; a whole array, slice or struct can read as a size or an address, so require one of its fields instead. A path is a name or up to four names joined by dots; a name that is a word of another language (`export`, `import`, `class`) is an ordinary Rust name here.'

/** One to {@link REPOSITORY_INSPECTION_SEGMENT_LIMIT} Rust identifiers joined by dots (the segment count is checked beside it). */
const RUST_INSPECTION_PATH_PATTERN =
  /^[A-Za-z_][A-Za-z\d_]*(?:\.[A-Za-z_][A-Za-z\d_]*)*$/

/**
 * The path of a value a Rust stop reads: a local or argument, or a field below it, as Rust names it.
 * Why its own rule and not {@link inspectionPathSchema}: the JavaScript profiles turn a path into a property read the debugger evaluates, so they refuse JavaScript's reserved words as a root and `constructor`, `prototype` and `__proto__` as a segment. A Rust path is never evaluated: {@link inspectRustVariables} finds each name in the lists of variables the debugger reports. `export`, `import`, `class` or `function` is an ordinary local in Rust code about JavaScript, and `constructor` an ordinary field.
 */
const rustInspectionPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_INSPECTION_PATH_LIMIT_CHARS)
  .refine(
    (path) =>
      RUST_INSPECTION_PATH_PATTERN.test(path) &&
      path.split('.').length <= REPOSITORY_INSPECTION_SEGMENT_LIMIT,
    `Use up to ${REPOSITORY_INSPECTION_SEGMENT_LIMIT} Rust identifiers joined by dots (letters, digits and "_", none starting with a digit), for example \`order.customer\`.`,
  )

/** The inspections of one Rust stop, with {@link RUST_INSPECTIONS_DESCRIPTION}: the shape and bounds of every profile's inspections, and Rust's own path rule ({@link rustInspectionPathSchema}); both `inspections` fields of the declaration (the first stop's and each additional stop's) are this schema, and {@link addStopInspectionIssues} adds the rule that a stop needs a required value. */
export const rustStopInspectionsSchema = z
  .array(
    z.strictObject({
      path: rustInspectionPathSchema,
      mode: z.enum(['value', 'type']),
      required: z.boolean(),
    }),
  )
  .min(1)
  .max(REPOSITORY_INSPECTION_LIMIT)
  .describe(RUST_INSPECTIONS_DESCRIPTION)

export const rustAdditionalStopSchema = nodeTestStopSchema.extend({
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
