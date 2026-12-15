import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { test } from 'node:test'

import { RUST_TEST_MANIFEST_MAX_BYTES } from '../constants'
import { StudyError } from '../errors'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'
import {
  planRustTestExecution,
  type RustTestExecutionPlan,
} from '../utils/planRustTestExecution'

import { createLibraryClock } from './utils/libraryRouteFixture'
import {
  artifactLine,
  cargoRunnerRecord,
  createRustSpawner,
  rustCommandKind,
  type RustCommandScripts,
  writeCaptureRecord,
} from './utils/rustCommandSpawner'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  rustConfiguration,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

/** Prepares a run and returns what the preparation threw, or `undefined` when it launched the test. */
async function preparedFailure(
  harness: ReturnType<typeof rustTestRunHarness>,
): Promise<unknown> {
  return harness.run.prepare().then(
    () => undefined,
    (error: unknown) => error,
  )
}

/** Plans the declaration against the fixture workspace with a fake Cargo; returns the plan or what it threw, and the fake Cargo. */
async function planWith(
  workspace: RustWorkspace,
  configuration: RustTestConfiguration,
) {
  const cargo = createRustSpawner(workspace)
  let plan: RustTestExecutionPlan | undefined
  let failure: unknown
  try {
    plan = await planRustTestExecution(
      workspace.root,
      'cargo',
      configuration,
      new AbortController().signal,
      { spawner: cargo.spawner, clock: createLibraryClock(), env: {} },
    )
  } catch (error) {
    failure = error
  }
  return { plan, failure, cargo }
}

/** The fixture's integration test `api` of `fallow-core` as the declared test, its stop on the `assert_eq!` line. */
function coreApiTest(workspace: RustWorkspace): Partial<RustTestConfiguration> {
  return {
    testFile: 'crates/core/tests/api.rs',
    testHash: workspace.hash('crates/core/tests/api.rs'),
    testName: 'api_works',
    source: {
      path: 'crates/core/tests/api.rs',
      hash: workspace.hash('crates/core/tests/api.rs'),
      line: 3,
      column: 5,
    },
    additionalStops: [],
  }
}

/** Cargo's answers for a build of the `api` integration test: one test artifact of `fallow-core`'s `api`, and a list that holds `api_works`. */
function coreApiScripts(workspace: RustWorkspace): RustCommandScripts {
  return {
    build: (control): void => {
      control.stdout(
        artifactLine({
          packageId: workspace.packageIds['fallow-core'] ?? '',
          name: 'api',
          kind: 'test',
          srcPath: workspace.file('crates/core/tests/api.rs'),
          executable: workspace.binary,
        }),
      )
      control.stdout('{"reason":"build-finished","success":true}\n')
      control.exit(0)
    },
    list: (control): void => {
      control.stdout('api_works: test\n')
      control.exit(0)
    },
  }
}

// protects=an integration test target whose `[[test]]` entry sets `harness = false` (its binary is its own `main`) is refused before Cargo builds it and before its binary's `--list` runs that `main`; fails_when=the manifest is not read, the entry is not matched by name, or the refusal comes after the build or the listing; no_claim=real Cargo (cargo 1.98.1 measured: the artifact and the listing cannot tell such a target)
test('an integration test whose [[test]] entry sets harness = false is refused before any build or listing', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeFile(
    workspace.file('crates/core/Cargo.toml'),
    '[package]\nname = "fallow-core"\n\n[[test]]\nname = "api"\nharness = false\n',
  )
  const harness = rustTestRunHarness(workspace, {
    configuration: coreApiTest(workspace),
    scripts: coreApiScripts(workspace),
  })

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.deepEqual(failure.details, {
    reason: 'harness-false',
    sideEffects: 'none',
    package: 'fallow-core',
    target: { kind: 'test', name: 'api' },
    path: 'crates/core/Cargo.toml',
  })
  assert.equal(
    failure.message,
    'The target "api" (test) of package "fallow-core" sets `harness = false` in "crates/core/Cargo.toml": it runs its own `main` instead of libtest, so Codebook cannot run one test of it or pause in it by name. Nothing of the target was built or run.',
  )
  assert.deepEqual(harness.cargo.requests.map(rustCommandKind), ['metadata'])
  assert.equal(harness.debug.input, undefined)
})

// protects=the usual Criterion setup, a `[[bench]]` entry with `harness = false` beside an ordinary integration test of the same name, still plans, builds, lists and launches that test; fails_when=bench entries are read as if they configured the test target; no_claim=real Cargo
test('a normal integration test beside a [[bench]] entry with harness = false is planned and built as before', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeFile(
    workspace.file('crates/core/Cargo.toml'),
    '[package]\nname = "fallow-core"\n\n[[bench]]\nname = "api"\nharness = false\n',
  )
  const harness = rustTestRunHarness(workspace, {
    configuration: coreApiTest(workspace),
    scripts: coreApiScripts(workspace),
  })

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.equal(failure, undefined)
  assert.deepEqual(harness.cargo.requests.map(rustCommandKind), [
    'metadata',
    'build',
    'recorder',
    'capture',
    'list',
  ])
  assert.equal(harness.debug.input?.testName, 'api_works')
})

// protects=`[lib] harness = false` refuses the library's unit tests before Cargo builds them, whatever the library's name; fails_when=the `[lib]` table is not read for a library target; no_claim=real Cargo
test('[lib] harness = false refuses the library unit tests before any build', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeFile(
    workspace.file('crates/types/Cargo.toml'),
    '[package]\nname = "fallow-types"\n\n[lib]\nharness = false\n',
  )
  const harness = rustTestRunHarness(workspace)

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.details?.reason, 'harness-false')
  assert.deepEqual(failure.details?.target, {
    kind: 'lib',
    name: 'fallow_types',
  })
  assert.deepEqual(harness.cargo.requests.map(rustCommandKind), ['metadata'])
})

// protects=a `[[bin]]` entry with `harness = false` refuses the binary's unit tests; fails_when=the `[[bin]]` array is not read for a binary target; no_claim=real Cargo
test('a [[bin]] entry with harness = false refuses the binary unit tests', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeFile(
    workspace.file('crates/core/Cargo.toml'),
    '[package]\nname = "fallow-core"\n\n[[bin]]\nname = "fallow"\npath = "src/main.rs"\nharness = false\n',
  )
  const configuration = rustConfiguration(workspace, {
    testFile: 'crates/core/src/main.rs',
    testHash: workspace.hash('crates/core/src/main.rs'),
    testName: 'tests::prints',
    source: {
      path: 'crates/core/src/main.rs',
      hash: workspace.hash('crates/core/src/main.rs'),
      line: 2,
      column: 5,
    },
  })

  // Act
  const { plan, failure, cargo } = await planWith(workspace, configuration)

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.details?.reason, 'harness-false')
  assert.deepEqual(failure.details?.target, { kind: 'bin', name: 'fallow' })
  assert.deepEqual(cargo.requests.map(rustCommandKind), ['metadata'])
})

// protects=a `[[test]]` entry that names the target and leaves the harness alone, or keeps it with `harness = true`, plans its integration test as before; fails_when=any matched entry is refused, or a missing `harness` reads as false; no_claim=real Cargo
for (const entry of [
  { label: 'without harness', lines: '[[test]]\nname = "api"\n' },
  {
    label: 'with harness = true',
    lines: '[[test]]\nname = "api"\nharness = true\n',
  },
])
  test(`a [[test]] entry ${entry.label} plans its integration test as before`, async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)
    await writeFile(
      workspace.file('crates/core/Cargo.toml'),
      `[package]\nname = "fallow-core"\n\n${entry.lines}`,
    )
    const configuration = rustConfiguration(workspace, coreApiTest(workspace))

    // Act
    const { plan, failure } = await planWith(workspace, configuration)

    // Assert
    assert.equal(failure, undefined)
    assert.deepEqual(plan?.target, {
      kind: 'test',
      name: 'api',
      srcRealPath: workspace.file('crates/core/tests/api.rs'),
    })
  })

// protects=a test target Cargo discovered by itself, with no entry in the manifest, keeps Cargo's default harness and plans as before, also when another target's entry sets `harness = false`; fails_when=an entry of another name is matched, or a target without an entry is refused; no_claim=real Cargo
test('a test target Cargo discovered by itself is planned as before beside another entry with harness = false', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeFile(
    workspace.file('crates/core/Cargo.toml'),
    '[package]\nname = "fallow-core"\n\n[[test]]\nname = "smoke"\npath = "tests/smoke.rs"\nharness = false\n',
  )
  const configuration = rustConfiguration(workspace, coreApiTest(workspace))

  // Act
  const { plan, failure } = await planWith(workspace, configuration)

  // Assert
  assert.equal(failure, undefined)
  assert.equal(plan?.target.name, 'api')
})

// protects=an entry without `name` is matched by its `path`, resolved against the manifest's folder and compared canonically with the target's root file, so another spelling of the same file still refuses; fails_when=a path-only entry is ignored or its path is compared as text; no_claim=that Cargo accepts such an entry (Cargo's book requires `name` for every target but `[lib]`)
test('an entry that gives only path is matched by its path', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeFile(
    workspace.file('crates/core/Cargo.toml'),
    '[package]\nname = "fallow-core"\n\n[[test]]\npath = "./tests/../tests/api.rs"\nharness = false\n',
  )
  const configuration = rustConfiguration(workspace, coreApiTest(workspace))

  // Act
  const { plan, failure, cargo } = await planWith(workspace, configuration)

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.details?.reason, 'harness-false')
  assert.deepEqual(cargo.requests.map(rustCommandKind), ['metadata'])
})

/** Each manifest that gives no answer, how it is written, and the words its refusal says about it. */
const MANIFESTS_WITHOUT_ANSWER: Array<{
  label: string
  write: (manifestPath: string) => Promise<void>
  words: string
}> = [
  {
    // A harness = false table at the top proves the oversized manifest is refused for its size, not parsed.
    label: 'over the size bound',
    write: (manifestPath): Promise<void> =>
      writeFile(
        manifestPath,
        `[package]\nname = "fallow-types"\n\n[lib]\nharness = false\n#${'x'.repeat(RUST_TEST_MANIFEST_MAX_BYTES)}\n`,
      ),
    words: 'is larger than 1,048,576 bytes or changed while Codebook read it',
  },
  {
    label: 'that does not parse',
    write: (manifestPath): Promise<void> =>
      writeFile(manifestPath, '[package\nname = "fallow-types"\n'),
    words: 'does not parse as a Cargo manifest',
  },
  {
    label: 'whose [lib] harness has a type Cargo refuses',
    write: (manifestPath): Promise<void> =>
      writeFile(
        manifestPath,
        '[package]\nname = "fallow-types"\n\n[lib]\nharness = "no"\n',
      ),
    words: 'does not parse as a Cargo manifest',
  },
  {
    // A folder in the manifest's place opens but cannot be read, also for a user who could read any file.
    label: 'that cannot be read',
    write: async (manifestPath): Promise<void> => {
      await rm(manifestPath)
      await mkdir(manifestPath)
    },
    words: 'could not be read',
  },
]

for (const manifest of MANIFESTS_WITHOUT_ANSWER)
  // protects=a package manifest that gives no answer about the target's harness refuses the run with the manifest reason before any build, since otherwise Codebook would run a `main` it knows nothing about; fails_when=such a manifest reads as harness kept, is parsed past the bound, or the refusal comes after the build; no_claim=real Cargo
  test(`a manifest ${manifest.label} is refused with the manifest reason before any build`, async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)
    await manifest.write(workspace.file('crates/types/Cargo.toml'))
    const harness = rustTestRunHarness(workspace)

    // Act
    const failure = await preparedFailure(harness)

    // Assert
    assert.ok(failure instanceof StudyError, String(failure))
    assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
    assert.equal(failure.details?.reason, 'manifest-unreadable')
    assert.equal(failure.details?.path, 'crates/types/Cargo.toml')
    assert.equal(
      failure.message,
      `The package manifest "crates/types/Cargo.toml" ${manifest.words}, so Codebook cannot tell whether the target "fallow_types" (lib) runs libtest or its own \`main\`; finding out would mean running that unknown \`main\`. Nothing of the target was built or run.`,
    )
    assert.deepEqual(harness.cargo.requests.map(rustCommandKind), ['metadata'])
  })

/** The fixture library's manifest as written when the run starts: no `[lib]` table, so the library keeps libtest. */
const TYPES_MANIFEST = '[package]\nname = "fallow-types"\n'

// protects=a manifest that turns `harness = false` after planning, while `cargo test --no-run` builds the target, refuses the run right after the build (before compiling the environment recorder, before the environment capture's Cargo run, and before `--list` or launch), saying that the target was built and nothing of it ran; fails_when=the builder skips re-reading the manifest right after the build and starts the environment capture or lists the binary; no_claim=real Cargo (that it builds the custom `main` when the edit lands before Cargo reads the manifest)
test('a manifest that sets harness = false during the build is refused before the environment capture or listing', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, {
    scripts: {
      build: async (control): Promise<void> => {
        await writeFile(
          workspace.file('crates/types/Cargo.toml'),
          `${TYPES_MANIFEST}\n[lib]\nharness = false\n`,
        )
        control.stdout(
          artifactLine({
            packageId: workspace.packageIds['fallow-types'] ?? '',
            name: 'fallow_types',
            kind: 'lib',
            srcPath: workspace.file('crates/types/src/lib.rs'),
            executable: workspace.binary,
          }),
        )
        control.stdout('{"reason":"build-finished","success":true}\n')
        control.exit(0)
      },
    },
  })

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.deepEqual(failure.details, {
    reason: 'harness-false',
    sideEffects: 'partial',
    package: 'fallow-types',
    target: { kind: 'lib', name: 'fallow_types' },
    path: 'crates/types/Cargo.toml',
  })
  assert.equal(
    failure.message,
    'The target "fallow_types" (lib) of package "fallow-types" sets `harness = false` in "crates/types/Cargo.toml": it runs its own `main` instead of libtest, so Codebook cannot run one test of it or pause in it by name. The target was built; nothing of it was run.',
  )
  assert.deepEqual(harness.cargo.requests.map(rustCommandKind), [
    'metadata',
    'build',
  ])
  assert.equal(harness.debug.input, undefined)
})

/**
 * Cargo's answers for the fixture library where an edit lands while the environment capture runs, the last Cargo command before the binary's `--list`: the edit, then the capture's usual record.
 * @param workspace - The fixture workspace.
 * @param edit - What changes in the workspace meanwhile.
 * @returns The scripts; every other command keeps its default answer.
 */
function editDuringCapture(
  workspace: RustWorkspace,
  edit: () => Promise<void>,
): RustCommandScripts {
  return {
    capture: async (control): Promise<void> => {
      await edit()
      await writeCaptureRecord(
        control.request,
        cargoRunnerRecord(workspace, control.request),
      )
      control.exit(0)
    },
  }
}

// protects=a manifest that turns `harness = false` after planning, while Cargo's last command before the listing runs and rebuilds the binary as that target's own `main`, refuses the run with harness-false before the built binary's `--list` would run that `main`, and before any launch, saying that the target was built and nothing of it ran; fails_when=the builder executes the binary without reading the manifest again after the environment capture, or compares the binary's hash first and so names a changed binary instead of the harness; no_claim=real Cargo (that it rebuilds such a binary under the same path)
test('a manifest that sets harness = false after planning is refused before the built binary is listed or launched', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, {
    scripts: editDuringCapture(workspace, async () => {
      await writeFile(
        workspace.file('crates/types/Cargo.toml'),
        `${TYPES_MANIFEST}\n[lib]\nharness = false\n`,
      )
      await writeFile(workspace.binary, '#!/bin/sh\necho custom main\n')
    }),
  })

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.deepEqual(failure.details, {
    reason: 'harness-false',
    sideEffects: 'partial',
    package: 'fallow-types',
    target: { kind: 'lib', name: 'fallow_types' },
    path: 'crates/types/Cargo.toml',
  })
  assert.equal(
    failure.message,
    'The target "fallow_types" (lib) of package "fallow-types" sets `harness = false` in "crates/types/Cargo.toml": it runs its own `main` instead of libtest, so Codebook cannot run one test of it or pause in it by name. The target was built; nothing of it was run.',
  )
  assert.deepEqual(harness.cargo.requests.map(rustCommandKind), [
    'metadata',
    'build',
    'recorder',
    'capture',
  ])
  assert.equal(harness.debug.input, undefined)
})

// protects=a manifest that stops parsing after planning refuses the run with the manifest reason before the built binary's `--list` runs a target Codebook can no longer tell from a `harness = false` one, and before any launch; fails_when=the second read is missing, or a manifest without an answer reads as libtest there; no_claim=real Cargo
test('a manifest that stops parsing after planning is refused before the built binary is listed or launched', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, {
    scripts: editDuringCapture(workspace, () =>
      writeFile(
        workspace.file('crates/types/Cargo.toml'),
        '[package\nname = "fallow-types"\n',
      ),
    ),
  })

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'manifest-unreadable')
  assert.equal(failure.details?.sideEffects, 'partial')
  assert.equal(failure.details?.path, 'crates/types/Cargo.toml')
  assert.equal(
    failure.message,
    'The package manifest "crates/types/Cargo.toml" does not parse as a Cargo manifest, so Codebook cannot tell whether the target "fallow_types" (lib) runs libtest or its own `main`; finding out would mean running that unknown `main`. The target was built; nothing of it was run.',
  )
  assert.deepEqual(harness.cargo.requests.map(rustCommandKind), [
    'metadata',
    'build',
    'recorder',
    'capture',
  ])
  assert.equal(harness.debug.input, undefined)
})

// protects=a binary the environment capture's Cargo rebuilt from a manifest that said `harness = false` only while Cargo read it is refused as binary-changed before its `--list` runs it, so a manifest changed back before the second read cannot hide that rebuild; fails_when=the builder lists a binary without comparing it with the build's hash first; no_claim=a rebuild that lands after that comparison, within the milliseconds before `--list` starts
test('a binary rebuilt while the manifest said harness = false is refused before it is listed, even when the manifest is changed back', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const manifest = workspace.file('crates/types/Cargo.toml')
  const harness = rustTestRunHarness(workspace, {
    scripts: editDuringCapture(workspace, async () => {
      await writeFile(manifest, `${TYPES_MANIFEST}\n[lib]\nharness = false\n`)
      await writeFile(workspace.binary, '#!/bin/sh\necho custom main\n')
      await writeFile(manifest, TYPES_MANIFEST)
    }),
  })

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.ok(failure instanceof StudyError, String(failure))
  assert.equal(failure.code, 'RUST_TEST_FAILED')
  assert.deepEqual(failure.details, { reason: 'binary-changed' })
  assert.deepEqual(harness.cargo.requests.map(rustCommandKind), [
    'metadata',
    'build',
    'recorder',
    'capture',
  ])
  assert.equal(harness.debug.input, undefined)
})
