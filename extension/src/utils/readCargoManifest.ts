import { stat } from 'node:fs/promises'

import type * as SmolToml from 'smol-toml' with { 'resolution-mode': 'import' }
import type { z } from 'zod'

import { RUST_TEST_MANIFEST_MAX_BYTES } from '../constants'
import { EvidenceIntegrityError } from '../errors'

import { readBoundedFile } from './readBoundedFile'

// smol-toml ships a CommonJS build beside its ESM one; `require` loads that build, and the VSIX build bundles it.
const { parse }: typeof SmolToml = require('smol-toml')

/**
 * Why a manifest gave no answer:
 * - `unreadable`: it is no regular file, or could not be opened or read
 * - `over-limit`: it is larger than {@link RUST_TEST_MANIFEST_MAX_BYTES}, or it changed while it was read
 * - `not-a-manifest`: it is not valid TOML, or the tables that were asked for have types Cargo refuses
 */
export type CargoManifestFailure =
  'unreadable' | 'over-limit' | 'not-a-manifest'

/**
 * Reads some tables of a `Cargo.toml`: bounded in size, parsed as TOML, checked for their shape. No Cargo command runs.
 * Called by {@link readCargoTargetHarness} for the target tables, and by {@link findRustStopOwners} for the name of a package outside the run's workspace.
 * @param manifestPath - The `Cargo.toml`; a link is followed.
 * @param schema - The tables to read.
 * @returns The tables, or why the manifest gave none; a manifest over the bound is never parsed.
 * @example await readCargoManifest('/repo/crates/core/Cargo.toml', z.object({ package: z.object({ name: z.string() }) })) // => { manifest: { package: { name: 'fallow-core' } } }
 */
export async function readCargoManifest<Schema extends z.ZodType>(
  manifestPath: string,
  schema: Schema,
): Promise<{ manifest: z.infer<Schema> } | { cause: CargoManifestFailure }> {
  // Only a regular file is opened: a named pipe would hold the open until something writes to it.
  const isFile = await stat(manifestPath).then(
    (info) => info.isFile(),
    () => false,
  )
  if (!isFile) return { cause: 'unreadable' }
  let bytes: Buffer
  try {
    bytes = await readBoundedFile(manifestPath, RUST_TEST_MANIFEST_MAX_BYTES)
  } catch (error) {
    // readBoundedFile reports a file over the bound, or one that changed during the read, as an integrity failure.
    return {
      cause:
        error instanceof EvidenceIntegrityError ? 'over-limit' : 'unreadable',
    }
  }
  let document: unknown
  try {
    // A large integer elsewhere in the manifest (`[package.metadata]`) parses as a BigInt instead of failing the read.
    document = parse(bytes.toString('utf8'), { integersAsBigInt: 'asNeeded' })
  } catch {
    return { cause: 'not-a-manifest' }
  }
  const parsed = schema.safeParse(document)
  return parsed.success
    ? { manifest: parsed.data }
    : { cause: 'not-a-manifest' }
}
