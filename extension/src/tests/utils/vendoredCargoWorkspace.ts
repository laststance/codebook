import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { sha256 } from '../../runtimeSupport/utils/sha256'

import type { RustProcessControl } from './rustCommandSpawner'
import type { RustWorkspace } from './rustWorkspaceFixture'

/** A library file whose second line a stop can name. */
const LIBRARY = 'pub fn answer() -> u8 {\n    7\n}\n'

/** The files beside the root workspace: a vendored workspace with its own settings, and a crate of its own inside the folder of `fallow-types`. */
const VENDORED_FILES: Record<string, string> = {
  'Cargo.toml':
    '[workspace]\nmembers = ["crates/*"]\nexclude = ["vendor/engine", "crates/types/other"]\n',
  'vendor/engine/Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
  'vendor/engine/crates/lock/Cargo.toml': '[package]\nname = "engine-lock"\n',
  'vendor/engine/crates/lock/src/lib.rs': LIBRARY,
  'vendor/engine/crates/util/Cargo.toml': '[package]\nname = "engine-util"\n',
  'vendor/engine/crates/util/src/lib.rs': LIBRARY,
  'crates/types/other/Cargo.toml': '[package]\nname = "other"\n',
  'crates/types/other/src/lib.rs': LIBRARY,
  'crates/types/examples/show.rs': 'fn main() {\n    println!("{}", 7);\n}\n',
}

/** What a test changes in the answer about one package of the root workspace. */
export type PackageChange = {
  targets?: Array<{
    name: string
    kind: string[]
    crate_types?: string[]
    src_path: string
    'required-features'?: string[]
  }>
}

/** The repository of {@link createRustWorkspace} with two more Cargo workspaces, `vendor/engine` and `crates/types/other`, and a fake Cargo that answers for each. */
export type VendoredRepository = {
  workspace: RustWorkspace
  /** SHA-256 of a vendored file as written. */
  hash(relativePath: string): string
  /** Answers `cargo metadata` as Cargo does: for the manifest it is given, or that of the folder it runs in, with every member of that manifest's workspace. */
  metadata(control: RustProcessControl): void
}

/**
 * Adds two Cargo workspaces to the fixture workspace: `vendor/engine` with `engine-lock` and `engine-util`, and the crate `crates/types/other`, which stands inside the folder of `fallow-types` and is none of its files.
 * @param workspace - The fixture workspace, whose root manifest is replaced by one that excludes both.
 * @param changes - What the answer about a package of the root workspace says beside its name and targets, by package name.
 * @returns The repository.
 * @example const repository = await addVendoredWorkspace(workspace, { 'fallow-types': { targets: [] } })
 */
export async function addVendoredWorkspace(
  workspace: RustWorkspace,
  changes: Record<string, PackageChange> = {},
): Promise<VendoredRepository> {
  for (const [path, content] of Object.entries(VENDORED_FILES)) {
    await mkdir(dirname(workspace.file(path)), { recursive: true })
    await writeFile(workspace.file(path), content)
  }
  const library = (folder: string, name: string) => ({
    id: `path+file://${workspace.file(folder)}#${name}@0.1.0`,
    name,
    manifest_path: workspace.file(`${folder}/Cargo.toml`),
    targets: [
      {
        name: name.replaceAll('-', '_'),
        kind: ['lib'],
        src_path: workspace.file(`${folder}/src/lib.rs`),
      },
    ],
  })
  const workspaceAnswer = (
    folder: string,
    packages: Array<ReturnType<typeof library>>,
  ) => ({
    packages,
    workspace_members: packages.map(({ id }) => id),
    target_directory: join(workspace.file(folder), 'target'),
    workspace_root: workspace.file(folder),
  })
  const others = [
    workspaceAnswer('vendor/engine', [
      library('vendor/engine/crates/lock', 'engine-lock'),
      library('vendor/engine/crates/util', 'engine-util'),
    ]),
    workspaceAnswer('crates/types/other', [
      library('crates/types/other', 'other'),
    ]),
  ]
  const rootAnswer = JSON.parse(workspace.metadataJson()) as {
    packages: Array<{ name: string; id: string }>
  }
  return {
    workspace,
    hash: (path) => sha256(VENDORED_FILES[path] ?? ''),
    metadata(control): void {
      const { arguments: given, cwd } = control.request
      const manifestIndex = given.indexOf('--manifest-path')
      const folder =
        manifestIndex === -1 ? cwd : dirname(given[manifestIndex + 1] ?? '')
      const answer = others.find(({ workspace_root }) =>
        folder.startsWith(workspace_root),
      ) ?? {
        ...rootAnswer,
        packages: rootAnswer.packages.map((pkg) => ({
          ...pkg,
          ...changes[pkg.name],
        })),
      }
      control.stdout(`${JSON.stringify(answer)}\n`)
      control.exit(0)
    },
  }
}
