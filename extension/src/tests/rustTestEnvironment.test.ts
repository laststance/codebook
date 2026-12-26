import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RustToolchainStatus } from '../rustTestRuntimeTypes'

import { createEnvironmentWith } from './utils/nodeServerEnvironment'

/** What the probe of a ready Mac answers, with the resolved programs under a private home folder. */
const READY_TOOLCHAIN: RustToolchainStatus = {
  ready: true,
  missing: [],
  cargoVersion: 'cargo 1.100.0 (abc 2026-11-01)',
  rustcVersion: 'rustc 1.100.0 (def 2026-11-01)',
  lldbDapVersion: 'lldb-dap 26.6',
  hasCargoManifest: true,
  developerMode: 'enabled',
  executables: {
    cargo: '/Users/ada/.cargo/bin/cargo',
    rustc: '/Users/ada/.cargo/bin/rustc',
    lldbDap: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
  },
}

/**
 * The rust-test modules an environment test loads: a host class that counts its creations and disposals, and a probe that answers `status` and counts its calls.
 * @param status - What the probe answers.
 * @returns The modules and the live counts.
 */
function countingRustTestModules(status: RustToolchainStatus) {
  const counts = {
    hostsCreated: 0,
    hostsDisposed: 0,
    probes: 0,
    /** The declared folder of each probe, `undefined` for one of the repository root. */
    cargoFolders: [] as Array<string | undefined>,
  }
  return {
    counts,
    modules: {
      './lldbDebugAdapter': {
        LldbDebugAdapterHost: class {
          constructor() {
            counts.hostsCreated += 1
          }
          dispose(): void {
            counts.hostsDisposed += 1
          }
        },
      },
      './utils/resolveRustToolchain': {
        probeRustToolchain: async (
          _workspace: string,
          _signal?: AbortSignal,
          deps?: { cargoFolder?: string },
        ): Promise<RustToolchainStatus> => {
          counts.probes += 1
          counts.cargoFolders.push(deps?.cargoFolder)
          return status
        },
      },
    },
  }
}

// protects=one codebook-lldb adapter host is created with the window's environment, so a launch.json entry of that type always meets its refusal, and it is disposed with the environment; fails_when=no host or a second host is created, or the environment's dispose leaves it registered; no_claim=the host's own refusal (its own tests)
test('the environment registers one codebook-lldb host and disposes it with the environment', async (context) => {
  // Arrange
  const rust = countingRustTestModules(READY_TOOLCHAIN)
  const { environment } = await createEnvironmentWith(context, {
    gaps: [],
    rustTestModules: rust.modules,
  })
  const createdBeforeDispose = rust.counts.hostsCreated

  // Act
  environment.dispose()

  // Assert
  assert.equal(createdBeforeDispose, 1)
  assert.equal(rust.counts.hostsCreated, 1)
  assert.equal(rust.counts.hostsDisposed, 1)
})

// protects=codebook_status reads rust-test from the passive probe with its versions, the Cargo.toml fact and Developer Mode, and never the resolved program paths; fails_when=the readiness is missing or an executable path reaches it; no_claim=the probe's programs
test('the environment reports rust-test readiness with the toolchain versions and no program path', async (context) => {
  // Arrange
  const rust = countingRustTestModules(READY_TOOLCHAIN)
  const { environment } = await createEnvironmentWith(context, {
    gaps: [],
    rustTestModules: rust.modules,
  })

  // Act
  // The environment answers from its own realm: a clone compares by value.
  const readiness = structuredClone(
    (await environment.prerequisites()).profiles?.['rust-test'],
  )

  // Assert
  assert.deepEqual(readiness, {
    ready: true,
    missing: [],
    rustToolchain: {
      cargoVersion: 'cargo 1.100.0 (abc 2026-11-01)',
      rustcVersion: 'rustc 1.100.0 (def 2026-11-01)',
      lldbDapVersion: 'lldb-dap 26.6',
      hasCargoManifest: true,
      developerMode: 'enabled',
    },
  })
  assert.equal(JSON.stringify(readiness).includes('/Users/ada'), false)
})

// protects=repeated status reads and a start within the reuse time share one passive probe, so a polling chat never runs cargo, rustc, lldb-dap and DevToolsSecurity on every call; fails_when=each read probes again; no_claim=the reuse time's length (createRustToolchainStatusCheck tests)
test('status reads and a rust-test start share one toolchain probe within its reuse time', async (context) => {
  // Arrange
  const rust = countingRustTestModules(READY_TOOLCHAIN)
  const { environment } = await createEnvironmentWith(context, {
    gaps: [],
    rustTestModules: rust.modules,
  })

  // Act
  await environment.prerequisites()
  await environment.prerequisites()
  await environment.rustTestStartPrerequisites?.()

  // Assert
  assert.equal(rust.counts.probes, 1)
})

// protects=a crate in a repository without a root Cargo.toml (solidjs/solid) can start, because its declared folder is the one that counts; fails_when=the start is refused for the root's missing manifest, or the shared answer about the root is changed by it
test('a Rust start with a declared cargoFolder asks for the Cargo.toml of that folder', async (context) => {
  // Arrange
  const rust = countingRustTestModules(READY_TOOLCHAIN)
  const { environment } = await createEnvironmentWith(context, {
    gaps: [],
    rustTestModules: rust.modules,
  })

  // Act
  await environment.rustTestStartPrerequisites?.('packages/compiler')
  await environment.rustBinStartPrerequisites?.('packages/compiler')
  await environment.prerequisites()

  // Assert
  assert.deepEqual(structuredClone(rust.counts.cargoFolders), [
    'packages/compiler',
    'packages/compiler',
    undefined,
  ])
})

// protects=a rust-test start waits on the toolchain's gaps and the workspace, never on the JavaScript debugger a Rust test does not use; fails_when=a disabled js-debug refuses a Rust start or a toolchain gap is dropped; no_claim=the run's own recheck before it builds
test('a rust-test start is refused for toolchain gaps and never for a disabled JavaScript debugger', async (context) => {
  // Arrange
  const unready = countingRustTestModules({
    ready: false,
    missing: [
      'The opened workspace has no root Cargo.toml. If a folder below it holds one, declare that folder as cargoFolder (API 1.66).',
    ],
    hasCargoManifest: false,
    executables: {},
  })
  const ready = countingRustTestModules(READY_TOOLCHAIN)
  const unreadyEnvironment = await createEnvironmentWith(context, {
    gaps: [],
    rustTestModules: unready.modules,
  })
  const withoutJsDebug = await createEnvironmentWith(context, {
    gaps: [],
    jsDebugEnabled: false,
    rustTestModules: ready.modules,
  })

  // Act
  // The environments answer from their own realm: a clone compares by value.
  const refused = structuredClone(
    await unreadyEnvironment.environment.rustTestStartPrerequisites?.(),
  )
  const accepted = structuredClone(
    await withoutJsDebug.environment.rustTestStartPrerequisites?.(),
  )

  // Assert
  assert.deepEqual(refused, {
    ready: false,
    missing: [
      'The opened workspace has no root Cargo.toml. If a folder below it holds one, declare that folder as cargoFolder (API 1.66).',
    ],
  })
  assert.deepEqual(accepted, { ready: true, missing: [] })
})
