import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'
import { buildAndVerifyRustBinBinary } from '../utils/buildRustBinBinary'
import { buildRustEnvironment } from '../utils/buildRustEnvironment'
import { buildAndVerifyRustTestBinary } from '../utils/buildRustTestBinary'
import { cargoTestSelectionArgs } from '../utils/cargoTestSelectionArgs'
import type { CargoBuildListener } from '../utils/createCargoBuildReader'
import { planRustBinExecution } from '../utils/planRustBinExecution'
import { planRustTestExecution } from '../utils/planRustTestExecution'

import { findRealRustc } from './utils/realRustc'
import { removeTestFolder } from './utils/removeTestFolder'

/** How long one real Cargo command of a test may take. */
const REAL_CARGO_TIMEOUT_MS = 60_000

/** The installed toolchain's own `cargo` and `rustc`; `undefined` without one, and the tests skip. */
const TOOLCHAIN = ((): { cargo: string; rustc: string } | undefined => {
  const rustc = findRealRustc()
  if (!rustc) return undefined
  const cargo = join(dirname(rustc), 'cargo')
  const answer = spawnSync(cargo, ['--version'], {
    timeout: REAL_CARGO_TIMEOUT_MS,
  })
  return answer.status === 0 ? { cargo, rustc } : undefined
})()
const SKIP = TOOLCHAIN ? false : 'no Rust toolchain on this machine'

/** One repository with two Cargo workspaces: the root one (resolver 1, with a root package, its tests and dependencies optimized) and `vendor/engine` with its own settings, whose `engine-lock` a root crate depends on. No package comes from a registry, so Cargo needs no network. */
const FILES: Record<string, string> = {
  'Cargo.toml':
    '[package]\nname = "rooty"\nversion = "0.1.0"\nedition = "2018"\n\n[workspace]\nmembers = ["crates/cli"]\nexclude = ["vendor"]\nresolver = "1"\n\n[patch.crates-io]\nunused = { path = "vendor/unused" }\n\n[profile.dev]\ndebug = false\n\n[profile.dev.package."*"]\nopt-level = 3\n\n[profile.test]\nopt-level = 3\ndebug = 0\n',
  'src/lib.rs': '',
  'crates/cli/Cargo.toml':
    '[package]\nname = "cli"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nengine-lock = { path = "../../vendor/engine/crates/lock" }\n\n[dev-dependencies]\nengine-check = { path = "../../vendor/engine/crates/check" }\n\n[features]\nfancy = []\n\n[[test]]\nname = "gated"\nrequired-features = ["fancy"]\n',
  'crates/cli/src/lib.rs':
    'pub fn locked() -> u32 {\n    engine_lock::lock(20)\n}\n',
  'crates/cli/tests/gated.rs':
    '#[test]\nfn is_fancy() {\n    assert!(cfg!(feature = "fancy"));\n    assert_eq!(cli::locked(), 42);\n}\n',
  'crates/cli/examples/show.rs':
    'fn main() {\n    println!("{}", cli::locked());\n}\n',
  'vendor/engine/Cargo.toml':
    '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
  'vendor/engine/.cargo/config.toml':
    '[env]\nENGINE_MODE = "vendored"\n\n[term]\ncolor = "always"\n',
  'vendor/engine/crates/check/Cargo.toml':
    '[package]\nname = "engine-check"\nversion = "0.1.0"\nedition = "2021"\n',
  'vendor/engine/crates/check/src/lib.rs': 'pub fn check() -> u8 {\n    1\n}\n',
  'vendor/unused/Cargo.toml':
    '[package]\nname = "unused"\nversion = "0.1.0"\nedition = "2021"\n\n[workspace]\n',
  'vendor/unused/src/lib.rs': 'pub fn unused() -> u8 {\n    1\n}\n',
  'crates/cli/src/main.rs':
    'fn main() {\n    println!("{}", cli::locked());\n}\n',
  'vendor/engine/crates/lock/Cargo.toml':
    '[package]\nname = "engine-lock"\nversion = "0.1.0"\nedition = "2021"\n',
  'vendor/engine/crates/lock/src/lib.rs':
    'pub fn lock(count: u32) -> u32 {\n    let doubled = count * 2;\n    doubled + 2\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn locks() {\n        assert_eq!(super::lock(1), 4);\n    }\n}\n',
}
const LOCK = 'vendor/engine/crates/lock/src/lib.rs'

/** Writes the repository into a temporary folder. */
async function createRepository(context: {
  after(callback: () => Promise<void>): void
}): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-rust-real-')),
  )
  context.after(() => removeTestFolder(root))
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}

/** A stop on a line of a fixture file. */
const stopAt = (path: string, line: number) => ({
  path,
  hash: sha256(FILES[path] ?? ''),
  line,
  column: 5,
})

/** What every declaration here has beside its test or program. */
const COMMON = {
  version: 1 as const,
  book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
  inspections: [{ path: 'count', mode: 'value' as const, required: true }],
}

/** Keeps the states a real build tells. */
function buildStates(): { states: string[]; onBuild: CargoBuildListener } {
  const states: string[] = []
  return {
    states,
    onBuild: {
      onLine: () => undefined,
      onState: (state) => states.push(state),
      onEnd: () => undefined,
    },
  }
}

/** Plans and builds a test with the real Cargo. */
async function buildTest(
  root: string,
  declaration: Pick<
    RustTestConfiguration,
    'testFile' | 'testName' | 'source' | 'cargoFolder' | 'features' | 'target'
  > & { testHash?: string },
) {
  assert.ok(TOOLCHAIN)
  const { signal } = new AbortController()
  const { states, onBuild } = buildStates()
  const plan = await planRustTestExecution(
    root,
    TOOLCHAIN.cargo,
    {
      ...COMMON,
      adapter: 'cargo-test',
      testHash: sha256(FILES[declaration.testFile] ?? ''),
      ...declaration,
    },
    signal,
  )
  const built = await buildAndVerifyRustTestBinary(TOOLCHAIN, plan, signal, {
    onBuild,
  })
  return { plan, built, states }
}

// protects=Cargo really builds a test of a vendored workspace the way its project does, its own `.cargo/config.toml` included, and tells its count although that file colors Cargo's output; fails_when=Cargo runs in the repository root, or its bar is written in another form than the reader knows
test(
  "a real test of a vendored workspace builds in its folder with that folder's Cargo settings",
  { skip: SKIP },
  async (context) => {
    // Arrange
    const root = await createRepository(context)

    // Act
    const { built, states } = await buildTest(root, {
      cargoFolder: 'vendor/engine',
      testFile: LOCK,
      testName: 'tests::locks',
      source: stopAt(LOCK, 2),
    })

    // Assert
    assert.equal(
      built.executable.startsWith(join(root, 'vendor/engine/target')),
      true,
    )
    assert.equal(built.launch.environment.ENGINE_MODE, 'vendored')
    assert.equal(built.launch.cwd, join(root, 'vendor/engine/crates/lock'))
    assert.ok(
      states.some((state) => /^Compiling \d+ of \d+$/.test(state)),
      states.join('\n'),
    )
  },
)

// protects=in a workspace whose tests and dependencies are optimized and without debug information, the test's own package and the vendored crate with the stop have both their lines and their variables, and a declared feature is really on although resolver 1 ignores it for a package that is not the root's; fails_when=an override or the package's manifest is missing
test(
  'a real test of the root workspace compiles the vendored crate for the debugger with the declared feature on',
  { skip: SKIP },
  async (context) => {
    // Arrange
    assert.ok(TOOLCHAIN)
    const root = await createRepository(context)

    // Act
    const { plan, built } = await buildTest(root, {
      testFile: 'crates/cli/tests/gated.rs',
      testName: 'is_fancy',
      features: ['fancy'],
      source: stopAt(LOCK, 3),
    })
    const ran = spawnSync(built.executable, ['--exact', 'is_fancy'], {
      encoding: 'utf8',
      env: built.launch.environment,
      timeout: REAL_CARGO_TIMEOUT_MS,
    })
    // The run's own selection and environment again: Cargo compiles nothing and reports how the run compiled each package. With `CI` set, as on a runner, Cargo 1.99 and later leaves incremental compilation out and would build another set of files.
    const messages = spawnSync(
      TOOLCHAIN.cargo,
      [
        'test',
        '--no-run',
        '--message-format=json',
        ...cargoTestSelectionArgs(plan, process.platform),
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: buildRustEnvironment(process.env),
        timeout: REAL_CARGO_TIMEOUT_MS,
      },
    )
    const compiled = messages.stdout
      .split('\n')
      .filter((line) => line.includes('"compiler-artifact"'))
      .map((line) => JSON.parse(line))
    const vendored = compiled.find(
      ({ target }) => target.name === 'engine_lock',
    )
    const tested = compiled.find(({ target }) => target.name === 'gated')

    // Assert
    assert.deepEqual(
      plan.stopDependencies.map(({ name }) => name),
      ['engine-lock'],
    )
    assert.equal(ran.status, 0, ran.stdout)
    assert.match(ran.stdout, /1 passed/)
    assert.equal(vendored.fresh, true)
    assert.equal(vendored.profile.opt_level, '0')
    assert.equal(vendored.profile.debuginfo, 2)
    assert.equal(tested.profile.opt_level, '0')
    assert.equal(tested.profile.debuginfo, 2)
  },
)

// protects=a real example builds, and Cargo's own run of it gives the environment; fails_when=the example's artifact is not recognized, or `cargo run` is asked for a binary
test(
  'a real example builds and has the environment Cargo gives it',
  { skip: SKIP },
  async (context) => {
    // Arrange
    assert.ok(TOOLCHAIN)
    const root = await createRepository(context)
    const { signal } = new AbortController()
    const configuration: RustBinConfiguration = {
      ...COMMON,
      adapter: 'cargo-bin',
      package: 'cli',
      example: 'show',
      args: [],
      cwd: '.',
      source: stopAt('crates/cli/examples/show.rs', 2),
    }
    // The machine's own Cargo settings are not this test's subject.
    const deps = { homeDirectory: root, env: { ...process.env } }

    // Act
    const plan = await planRustBinExecution(
      root,
      TOOLCHAIN,
      configuration,
      signal,
      deps,
    )
    const built = await buildAndVerifyRustBinBinary(
      TOOLCHAIN,
      plan,
      signal,
      deps,
    )
    const ran = spawnSync(built.executable, { encoding: 'utf8' })

    // Assert
    assert.equal(ran.stdout, '42\n')
    assert.equal(built.captured.environment.CARGO_PKG_NAME, 'cli')
  },
)

// protects=Cargo's own build says which package of the repository the chosen target compiles; fails_when=an unused patch, or a dev-dependency of a binary, counts as compiled, or a compiled one as missing
test(
  'a real stop is placed only in a package the chosen target compiles',
  { skip: SKIP },
  async (context) => {
    // Arrange
    assert.ok(TOOLCHAIN)
    const toolchain = TOOLCHAIN
    const root = await createRepository(context)
    const CHECK = 'vendor/engine/crates/check/src/lib.rs'
    const UNUSED = 'vendor/unused/src/lib.rs'
    const { signal } = new AbortController()
    const reasonOf = (building: Promise<unknown>) =>
      building.then(
        () => 'built',
        (error: unknown) =>
          error instanceof StudyError ? error.details?.reason : error,
      )
    const asBinary = async (path: string) => {
      const deps = { homeDirectory: root, env: { ...process.env } }
      const plan = await planRustBinExecution(
        root,
        toolchain,
        {
          ...COMMON,
          adapter: 'cargo-bin',
          package: 'cli',
          args: [],
          cwd: '.',
          source: stopAt(path, 2),
        },
        signal,
        deps,
      )
      return reasonOf(
        buildAndVerifyRustBinBinary(toolchain, plan, signal, deps),
      )
    }
    const asTest = (path: string) =>
      reasonOf(
        buildTest(root, {
          testFile: 'crates/cli/tests/gated.rs',
          testName: 'is_fancy',
          features: ['fancy'],
          source: stopAt(path, 2),
        }),
      )

    // Act
    const outcomes = {
      binaryInDependency: await asBinary(LOCK),
      binaryInDevDependency: await asBinary(CHECK),
      testInDevDependency: await asTest(CHECK),
      testInUnusedPatch: await asTest(UNUSED),
    }

    // Assert
    assert.deepEqual(outcomes, {
      binaryInDependency: 'built',
      binaryInDevDependency: 'breakpoint-unbound',
      testInDevDependency: 'built',
      testInUnusedPatch: 'breakpoint-unbound',
    })
  },
)

// protects=Cargo's own refusal of a target behind a feature becomes the list to declare; fails_when=a new Cargo words it otherwise, or its sentence is lost on the way
test(
  'a real target whose feature is off is refused with the list to declare',
  { skip: SKIP },
  async (context) => {
    // Arrange
    const root = await createRepository(context)

    // Act
    const failure = await buildTest(root, {
      testFile: 'crates/cli/tests/gated.rs',
      testName: 'is_fancy',
      source: stopAt('crates/cli/tests/gated.rs', 3),
    }).then(
      () => undefined,
      (error: unknown) => error,
    )

    // Assert
    assert.ok(failure instanceof StudyError)
    assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
    assert.equal(failure.details?.reason, 'required-features')
    assert.deepEqual(failure.details?.features, ['fancy'])
  },
)

// protects=a member behind a linked folder is tested with its features in the workspace that has it, and nothing is written into the folder the link leads to; fails_when=Cargo is given the folder's own manifest, which belongs to another workspace here
test(
  'a real member behind a link is built with its features in the planned workspace',
  { skip: SKIP },
  async (context) => {
    // Arrange
    const root = await createRepository(context)
    const LINKED = 'vendor/linked/src/lib.rs'
    const source =
      '#[test]\nfn is_fancy() {\n    assert!(cfg!(feature = "fancy"));\n}\n'
    await mkdir(join(root, 'vendor/linked/src'), { recursive: true })
    await writeFile(
      join(root, 'vendor/linked/Cargo.toml'),
      '[package]\nname = "linked"\nversion = "0.1.0"\nedition = "2021"\n\n[features]\nfancy = []\n',
    )
    await writeFile(join(root, LINKED), source)
    await symlink('../vendor/linked', join(root, 'crates/linked'))
    await writeFile(
      join(root, 'Cargo.toml'),
      '[workspace]\nmembers = ["crates/cli", "crates/linked"]\nexclude = ["vendor"]\nresolver = "2"\n',
    )

    // Act
    const { built } = await buildTest(root, {
      testFile: LINKED,
      testHash: sha256(source),
      testName: 'is_fancy',
      features: ['fancy'],
      source: stopAt('crates/cli/src/lib.rs', 2),
    })

    // Assert
    assert.equal(built.executable.startsWith(join(root, 'target')), true)
    assert.deepEqual((await readdir(join(root, 'vendor/linked'))).sort(), [
      'Cargo.toml',
      'src',
    ])
  },
)

// protects=a stop in a file the tested package takes in from a crate of its own goes on to the debugger, as it did before a stop in a dependency was possible; fails_when=the crate's absence from the build is taken for the file's
test(
  'a real stop in a file taken in with #[path] from a crate inside the package is built',
  { skip: SKIP },
  async (context) => {
    // Arrange
    const root = await createRepository(context)
    const HELPER = 'crates/cli/helper/src/util.rs'
    const helper = 'pub fn three() -> u8 {\n    3\n}\n'
    const library =
      '#[path = "../helper/src/util.rs"]\npub mod util;\n\n#[test]\nfn is_three() {\n    assert_eq!(util::three(), 3);\n}\n'
    await mkdir(join(root, 'crates/cli/helper/src'), { recursive: true })
    await writeFile(
      join(root, 'crates/cli/helper/Cargo.toml'),
      '[package]\nname = "helper"\nversion = "0.1.0"\nedition = "2021"\n',
    )
    await writeFile(join(root, HELPER), helper)
    await writeFile(join(root, 'crates/cli/src/lib.rs'), library)

    // Act
    const { built } = await buildTest(root, {
      testFile: 'crates/cli/src/lib.rs',
      testHash: sha256(library),
      testName: 'is_three',
      target: { kind: 'lib' },
      source: { path: HELPER, hash: sha256(helper), line: 2, column: 5 },
    })

    // Assert
    assert.equal(built.executable.startsWith(join(root, 'target')), true)
  },
)
