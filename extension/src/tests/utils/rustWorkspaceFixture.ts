import { chmod, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { RustTestConfiguration } from '../../rustTestConfigSchemas'
import type { RustTestExecutionPlan } from '../../utils/planRustTestExecution'

import { removeTestFolder } from './removeTestFolder'

/** The test every Rust fixture runs: a unit test inside a module of `pantry-types`. */
export const RUST_TEST_NAME = 'near_misses::tests::nearest_label_finds_typo'

/** The module the test lives in; its line 5 and 18 hold statements the stops name. */
export const NEAR_MISSES_SOURCE = `pub fn nearest_label(input: &str, candidates: &[&str]) -> Option<String> {
    let mut best: Option<String> = None;
    for candidate in candidates {
        if candidate.len() == input.len() {
            best = Some(candidate.to_string());
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nearest_label_finds_typo() {
        let typo = "lenght";
        let found = nearest_label(typo, &["length", "width"]);
        assert_eq!(found, Some("length".to_string()));
    }
}
`

/** The files of the fixture workspace, by repository-relative path. */
const WORKSPACE_FILES: Record<string, string> = {
  'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
  'crates/types/Cargo.toml': '[package]\nname = "pantry-types"\n',
  'crates/types/src/lib.rs': 'pub mod near_misses;\n',
  'crates/types/src/near_misses.rs': NEAR_MISSES_SOURCE,
  'crates/core/Cargo.toml': '[package]\nname = "pantry-core"\n',
  'crates/core/src/lib.rs': 'pub fn core() -> u8 {\n    7\n}\n',
  'crates/core/src/main.rs': 'fn main() {\n    println!("{}", 7);\n}\n',
  'crates/core/src/walk.rs': 'pub fn walk() -> u8 {\n    1\n}\n',
  'crates/core/tests/api.rs':
    '#[test]\nfn api_works() {\n    assert_eq!(1, 1);\n}\n',
  'crates/cli/Cargo.toml': '[package]\nname = "pantry-cli"\n',
  'crates/cli/src/lib.rs': 'pub fn cli() -> u8 {\n    3\n}\n',
  'crates/cli/tests/api.rs':
    '#[test]\nfn api_works() {\n    assert_eq!(2, 2);\n}\n',
  'vendor/outside.rs': 'pub fn outside() -> u8 {\n    9\n}\n',
}

/** One Cargo target as `cargo metadata` lists it. */
type MetadataTarget = { name: string; kind: string[]; src_path: string }

/** A temporary Cargo workspace on disk, with what `cargo metadata` would say about it and a compiled test binary. */
export type RustWorkspace = {
  /** The canonical workspace root. */
  root: string
  /** Canonical path of a repository-relative file. */
  file(relativePath: string): string
  /** SHA-256 of a repository-relative file as written. */
  hash(relativePath: string): string
  /** Package ids by package name. */
  packageIds: Record<string, string>
  /** Canonical package folders by package name. */
  packageRoots: Record<string, string>
  /** The canonical target folder. */
  targetDirectory: string
  /** The executable test binary of `pantry-types`'s library, inside the target folder. */
  binary: string
  /** The JSON `cargo metadata --no-deps --format-version 1` prints for the workspace. */
  metadataJson(): string
}

/**
 * Writes a Cargo workspace of three members (`pantry-types`, `pantry-core` with a library, a binary and an integration test `api`, `pantry-cli` with its own integration test `api`), a file outside every member, and an executable test binary of `pantry-types` in `target/debug/deps`.
 * @param context - The test, whose cleanup removes the folder.
 * @returns The workspace's paths, hashes, ids and metadata.
 * @example const workspace = await createRustWorkspace(context); workspace.file('crates/types/src/near_misses.rs')
 */
export async function createRustWorkspace(context: {
  after(callback: () => Promise<void>): void
}): Promise<RustWorkspace> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-rust-')))
  context.after(() => removeTestFolder(root))
  for (const [relativePath, content] of Object.entries(WORKSPACE_FILES)) {
    await mkdir(dirname(join(root, relativePath)), { recursive: true })
    await writeFile(join(root, relativePath), content)
  }
  const targetDirectory = join(root, 'target')
  const binary = join(targetDirectory, 'debug', 'deps', 'pantry_types-1a2b3c')
  await mkdir(dirname(binary), { recursive: true })
  await writeFile(binary, '#!/bin/sh\nexit 0\n')
  await chmod(binary, 0o755)
  const packageIds = {
    'pantry-types': 'path+file:///ws/crates/types#pantry-types@0.1.0',
    'pantry-core': 'path+file:///ws/crates/core#pantry-core@0.1.0',
    'pantry-cli': 'path+file:///ws/crates/cli#pantry-cli@0.1.0',
  }
  const packageRoots = {
    'pantry-types': join(root, 'crates/types'),
    'pantry-core': join(root, 'crates/core'),
    'pantry-cli': join(root, 'crates/cli'),
  }
  const target = (
    name: string,
    kind: string,
    relativePath: string,
  ): MetadataTarget => ({
    name,
    kind: [kind],
    src_path: join(root, relativePath),
  })
  const packages = [
    {
      id: packageIds['pantry-types'],
      name: 'pantry-types',
      manifest_path: join(root, 'crates/types/Cargo.toml'),
      targets: [target('pantry_types', 'lib', 'crates/types/src/lib.rs')],
    },
    {
      id: packageIds['pantry-core'],
      name: 'pantry-core',
      manifest_path: join(root, 'crates/core/Cargo.toml'),
      targets: [
        target('pantry_core', 'lib', 'crates/core/src/lib.rs'),
        target('pantry', 'bin', 'crates/core/src/main.rs'),
        target('api', 'test', 'crates/core/tests/api.rs'),
      ],
    },
    {
      id: packageIds['pantry-cli'],
      name: 'pantry-cli',
      manifest_path: join(root, 'crates/cli/Cargo.toml'),
      targets: [
        target('pantry_cli', 'lib', 'crates/cli/src/lib.rs'),
        target('api', 'test', 'crates/cli/tests/api.rs'),
      ],
    },
  ]
  return {
    root,
    file: (relativePath) => join(root, relativePath),
    hash: (relativePath) => sha256(WORKSPACE_FILES[relativePath] ?? ''),
    packageIds,
    packageRoots,
    targetDirectory,
    binary,
    metadataJson: () =>
      JSON.stringify({
        packages,
        workspace_members: packages.map((entry) => entry.id),
        target_directory: targetDirectory,
        workspace_root: root,
      }),
  }
}

/**
 * A valid `rust-test` declaration of the fixture's test: its file, one stop on line 18 reading `typo`, and whatever the test overrides.
 * @param workspace - The fixture workspace, whose hashes the declaration names.
 * @param overrides - Fields replaced as given.
 * @returns The declaration as the schema accepts it.
 * @example rustConfiguration(workspace, { package: 'pantry-types' })
 */
export function rustConfiguration(
  workspace: RustWorkspace,
  overrides: Partial<RustTestConfiguration> = {},
): RustTestConfiguration {
  return {
    version: 1,
    adapter: 'cargo-test',
    book: {
      bookId: 'rust-book',
      revision: 1,
      nodeId: 'nearest-label',
      anchorIndex: 0,
    },
    testFile: 'crates/types/src/near_misses.rs',
    testHash: workspace.hash('crates/types/src/near_misses.rs'),
    testName: RUST_TEST_NAME,
    source: {
      path: 'crates/types/src/near_misses.rs',
      hash: workspace.hash('crates/types/src/near_misses.rs'),
      line: 18,
      column: 9,
    },
    inspections: [{ path: 'typo', mode: 'value', required: true }],
    ...overrides,
  }
}

/**
 * The plan {@link planRustTestExecution} makes for the fixture's test: `pantry-types`, its library, one stop on line 18.
 * @param workspace - The fixture workspace.
 * @param overrides - Fields replaced as given.
 * @returns A sealed plan the builder takes.
 * @example rustPlan(workspace, { debugInfoPackages: ['pantry-types', 'pantry-core'] })
 */
export function rustPlan(
  workspace: RustWorkspace,
  overrides: Partial<RustTestExecutionPlan> = {},
): RustTestExecutionPlan {
  const testFile = workspace.file('crates/types/src/near_misses.rs')
  const testHash = workspace.hash('crates/types/src/near_misses.rs')
  const packageRoot =
    overrides.packageRoot ?? workspace.packageRoots['pantry-types'] ?? ''
  return {
    workspace: workspace.root,
    cargoRoot: workspace.root,
    cargoFeatures: {},
    packageId: workspace.packageIds['pantry-types'] ?? '',
    packageName: 'pantry-types',
    packageRoot,
    manifestPath: join(packageRoot, 'Cargo.toml'),
    targetDirectory: workspace.targetDirectory,
    target: {
      kind: 'lib',
      name: 'pantry_types',
      srcRealPath: workspace.file('crates/types/src/lib.rs'),
    },
    testFile: {
      declaredPath: 'crates/types/src/near_misses.rs',
      realPath: testFile,
      hash: testHash,
    },
    testName: RUST_TEST_NAME,
    stops: [
      {
        index: 0,
        declaredPath: 'crates/types/src/near_misses.rs',
        citedPath: 'crates/types/src/near_misses.rs',
        realPath: testFile,
        hash: testHash,
        line: 18,
        column: 9,
        inspections: [{ path: 'typo', mode: 'value', required: true }],
      },
    ],
    debugInfoPackages: ['pantry-types'],
    stopDependencies: [],
    ...overrides,
  }
}
