import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { isInsideFolder } from './isInsideFolder'
import type { RustRefusal } from './rustCargoShared'

/**
 * Resolves the folder Cargo runs in: the repository root, or the declared folder below it that holds a `Cargo.toml`.
 *
 * Why Cargo runs in it instead of getting `--manifest-path`: Cargo reads `.cargo/config.toml`, and rustup `rust-toolchain.toml`, from the working folder upwards, so a vendored workspace with its own of either builds only so the way its project builds it.
 * Called by {@link planRustTestExecution} and {@link planRustBinExecution} before any Cargo command.
 *
 * @param workspaceRoot - The canonical repository root.
 * @param cargoFolder - The declared folder, relative to the root.
 * @param refuse - Words the planner's refusal.
 * @returns The canonical folder.
 * @throws The refusal `cargo-folder-invalid` for a folder that is missing, holds no `Cargo.toml`, or leads out of the repository through a link.
 * @example await resolveCargoFolder('/repo', 'vendor/aube', refuse) // => '/repo/vendor/aube'
 */
export async function resolveCargoFolder(
  workspaceRoot: string,
  cargoFolder: string | undefined,
  refuse: RustRefusal,
): Promise<string> {
  if (cargoFolder === undefined) return workspaceRoot
  const folder = await realpath(join(workspaceRoot, cargoFolder)).catch(
    () => undefined,
  )
  const manifest =
    folder && (await realpath(join(folder, 'Cargo.toml')).catch(() => ''))
  const isManifest =
    manifest &&
    isInsideFolder(workspaceRoot, manifest) &&
    (await stat(manifest)).isFile()
  if (!folder || !isManifest || !isInsideFolder(workspaceRoot, folder))
    throw refuse(
      'cargo-folder-invalid',
      `cargoFolder "${cargoFolder}" is not a folder of the opened repository that holds a Cargo.toml. Declare the folder of the Cargo workspace or package, relative to the repository root. Nothing was built or run.`,
      { cargoFolder },
    )
  return folder
}
