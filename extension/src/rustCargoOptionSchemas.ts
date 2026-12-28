import { z } from 'zod'

import {
  RUST_CARGO_OPTIONS_API,
  RUST_FEATURE_NAME_LIMIT_CHARS,
  RUST_MAX_FEATURES,
} from './constants'
import { nodePackageFolderSchema } from './nodeLaunchSchemas'

/** One feature as `--features` takes it: a name, or `<dependency>/<name>`. A comma or a blank would end the name, a leading `-` would be a flag, and Cargo refuses `dep:` and `?` there. */
const CARGO_FEATURE_PATTERN =
  /^[A-Za-z0-9_][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_+.-]*)?$/

const cargoFeatureNameSchema = z
  .string()
  .max(RUST_FEATURE_NAME_LIMIT_CHARS)
  .regex(
    CARGO_FEATURE_PATTERN,
    'Use a Cargo feature name such as "runtime", or "<dependency>/<feature>".',
  )

/**
 * The fields with which a `rust-test` or `rust-bin` declaration says how the project calls Cargo: the folder Cargo runs in, and the features it enables.
 * Spread into both configurations and, without their texts, into both history headers.
 */
export const rustCargoOptionFields = {
  // "." says what leaving the field out says, so no reader of a declaration meets two spellings of the root.
  cargoFolder: nodePackageFolderSchema
    .transform((folder) => (folder === '.' ? undefined : folder))
    .optional()
    .describe(
      `Folder below the repository root whose \`Cargo.toml\` Cargo reads, such as "tools/native", for a workspace or package that the root \`Cargo.toml\` does not hold (API ${RUST_CARGO_OPTIONS_API}). Cargo runs in it, so its \`.cargo/config.toml\` and \`rust-toolchain.toml\` apply. Every path of the declaration stays relative to the repository root.`,
    ),
  features: z
    .array(cargoFeatureNameSchema)
    .min(1)
    .max(RUST_MAX_FEATURES)
    .optional()
    .describe(
      `Cargo features of the package to enable (\`--features\`), beside its default ones (API ${RUST_CARGO_OPTIONS_API}).`,
    ),
  allFeatures: z
    .boolean()
    .optional()
    .describe(
      `Enable every feature of the package (\`--all-features\`); declare it alone (API ${RUST_CARGO_OPTIONS_API}).`,
    ),
  noDefaultFeatures: z
    .boolean()
    .optional()
    .describe(
      `Leave the package's default features out (\`--no-default-features\`; API ${RUST_CARGO_OPTIONS_API}).`,
    ),
}

/** The features a declaration asks Cargo for. */
export type CargoFeatureSelection = {
  features?: readonly string[]
  allFeatures?: boolean
  noDefaultFeatures?: boolean
}

/** The declared Cargo options, as the headers of both Rust histories keep them. */
export type RustCargoOptions = CargoFeatureSelection & { cargoFolder?: string }

/**
 * Keeps the features a declaration really asks for; `false` asks for nothing.
 * Called by both planners and by both history headers' builders.
 * @example pickCargoFeatures({ allFeatures: false, features: ['runtime'], testName: 'a' }) // => { features: ['runtime'] }
 */
export function pickCargoFeatures({
  features,
  allFeatures,
  noDefaultFeatures,
}: CargoFeatureSelection): CargoFeatureSelection {
  return {
    ...(features ? { features } : {}),
    ...(allFeatures ? { allFeatures } : {}),
    ...(noDefaultFeatures ? { noDefaultFeatures } : {}),
  }
}

/**
 * Refuses `allFeatures` beside another feature field: Cargo would enable everything and say nothing about the rest.
 * Called by `rustTestConfigSchema` and `rustBinConfigSchema`.
 * @param selection - The declared features.
 * @param context - Zod's refinement context.
 * @example addCargoFeatureIssues({ allFeatures: true, features: ['a'] }, context) // one issue at `allFeatures`
 */
export function addCargoFeatureIssues(
  selection: CargoFeatureSelection,
  context: z.RefinementCtx,
): void {
  if (
    !selection.allFeatures ||
    (!selection.features && !selection.noDefaultFeatures)
  )
    return
  context.addIssue({
    code: 'custom',
    path: ['allFeatures'],
    message:
      'allFeatures enables every feature: declare it without features and noDefaultFeatures.',
  })
}
