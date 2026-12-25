import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  probeRustToolchain,
  resolveWorkspaceRustPrettyPrinter,
  type RustToolProbe,
} from '../utils/resolveRustToolchain'

import { removeTestFolder } from './utils/removeTestFolder'

/** What one fake probe answers. */
type ProbeAnswer = { ok: boolean; stdout: string; timedOut?: boolean }

/** The answers of a Mac with Cargo and rustc in `~/.cargo/bin` (the editor's environment names no PATH), the Command Line Tools' lldb-dap and Developer Mode on, keyed by `<program> <arguments>`. */
const READY_MAC: Record<string, ProbeAnswer> = {
  '/Users/learner/.cargo/bin/cargo --version': {
    ok: true,
    stdout: 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)',
  },
  '/Users/learner/.cargo/bin/rustc --version': {
    ok: true,
    stdout: 'rustc 1.100.0 (3c1a2b9d4 2026-11-20)',
  },
  '/usr/bin/xcrun --find lldb-dap': {
    ok: true,
    stdout: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
  },
  '/Library/Developer/CommandLineTools/usr/bin/lldb-dap --version': {
    ok: true,
    stdout: 'lldb-dap version 21.0.0',
  },
  '/usr/sbin/DevToolsSecurity -status': {
    ok: true,
    stdout: 'Developer mode is currently enabled.',
  },
}

/**
 * A probe that answers from a table and fails every call the table lacks, as a missing program does.
 * @param answers - Answers by `<program> <arguments>`.
 * @returns The probe and the calls it received.
 */
function tableProbe(answers: Record<string, ProbeAnswer>) {
  const calls: string[] = []
  const probe: RustToolProbe = async (program, args) => {
    const call = `${program} ${args.join(' ')}`
    calls.push(call)
    return answers[call] ?? { ok: false, stdout: '' }
  }
  return { probe, calls }
}

/** Probes the toolchain of a workspace that has a root Cargo.toml. */
function probeWith(answers: Record<string, ProbeAnswer>) {
  return probeRustToolchain('/repo', new AbortController().signal, {
    probe: tableProbe(answers).probe,
    platform: 'darwin',
    home: '/Users/learner',
    env: {},
    fileExists: async () => true,
  })
}

// protects=a machine with every tool reports ready with each version and the program the run will start; fails_when=a found tool is reported missing or its program path is lost; no_claim=the real `--version` output formats of each tool
test('a Mac with Cargo, rustc, lldb-dap and Developer Mode reads ready', async () => {
  // Arrange
  const answers = READY_MAC

  // Act
  const status = await probeWith(answers)

  // Assert
  assert.deepEqual(status, {
    ready: true,
    missing: [],
    cargoVersion: 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)',
    rustcVersion: 'rustc 1.100.0 (3c1a2b9d4 2026-11-20)',
    lldbDapVersion: 'lldb-dap version 21.0.0',
    hasCargoManifest: true,
    developerMode: 'enabled',
    executables: {
      cargo: '/Users/learner/.cargo/bin/cargo',
      rustc: '/Users/learner/.cargo/bin/rustc',
      lldbDap: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    },
  })
})

// protects=a missing lldb-dap is named with the install step for this platform, and no program path is kept for it; fails_when=the missing tool reads ready or keeps an executable; no_claim=the Command Line Tools installer
test('a missing lldb-dap is named with its install step and keeps no program path', async () => {
  // Arrange
  const answers = { ...READY_MAC }
  delete answers[
    '/Library/Developer/CommandLineTools/usr/bin/lldb-dap --version'
  ]

  // Act
  const status = await probeWith(answers)

  // Assert
  assert.equal(status.ready, false)
  assert.deepEqual(status.missing, [
    'Install Xcode Command Line Tools (`xcode-select --install`) so `lldb-dap` is available.',
  ])
  assert.equal(status.lldbDapVersion, undefined)
  assert.deepEqual(status.executables, {
    cargo: '/Users/learner/.cargo/bin/cargo',
    rustc: '/Users/learner/.cargo/bin/rustc',
  })
})

// protects=a tool that ran but did not answer in time (a busy machine) reads "did not answer", never "Install", so the learner is not sent to reinstall a working toolchain; fails_when=a timed-out probe is reported as missing; no_claim=the real 5 s bound
test('a cargo that did not answer in time reads as not answering, not as missing', async () => {
  // Arrange
  const answers: Record<string, ProbeAnswer> = {
    ...READY_MAC,
    '/Users/learner/.cargo/bin/cargo --version': {
      ok: false,
      stdout: '',
      timedOut: true,
    },
  }

  // Act
  const status = await probeWith(answers)

  // Assert
  assert.equal(status.ready, false)
  assert.deepEqual(status.missing, [
    '`cargo --version` did not answer within 5 s; the machine may be busy. Start the run again.',
  ])
  assert.equal(status.executables.cargo, undefined)
})

// protects=Developer Mode off is named with its fix before lldb-dap can hang at its first pause; fails_when=the disabled state is not read or not reported; no_claim=the macOS authorization prompt
test('Developer Mode turned off is named as missing', async () => {
  // Arrange
  const answers: Record<string, ProbeAnswer> = {
    ...READY_MAC,
    '/usr/sbin/DevToolsSecurity -status': {
      ok: true,
      stdout: 'Developer mode is currently disabled.',
    },
  }

  // Act
  const status = await probeWith(answers)

  // Assert
  assert.equal(status.ready, false)
  assert.equal(status.developerMode, 'disabled')
  assert.deepEqual(status.missing, [
    'macOS Developer Mode is disabled (`DevToolsSecurity -status`). Run `sudo DevToolsSecurity -enable` or authorize Developer Tools so `lldb-dap` can pause Rust processes without hanging.',
  ])
})

// protects=a Developer Mode that cannot be read does not block the run (a bounded launch attempt follows); fails_when=an unreadable state is reported as disabled or missing; no_claim=the launch's own bound
test('Developer Mode that cannot be read reads unknown and still ready', async () => {
  // Arrange
  const answers = { ...READY_MAC }
  delete answers['/usr/sbin/DevToolsSecurity -status']

  // Act
  const status = await probeWith(answers)

  // Assert
  assert.equal(status.developerMode, 'unknown')
  assert.equal(status.ready, true)
})

// protects=a workspace without a root Cargo.toml (every JavaScript repository codebook_status reads) is answered from the one stat, with no tool probe at all, and names only the missing Cargo.toml; fails_when=the probe runs the tool probes first or the status holds more; no_claim=a Cargo.toml below the root
test('a workspace without a root Cargo.toml is answered without probing any tool', async () => {
  // Arrange
  const table = tableProbe(READY_MAC)

  // Act
  const status = await probeRustToolchain(
    '/repo',
    new AbortController().signal,
    {
      probe: table.probe,
      platform: 'darwin',
      home: '/Users/learner',
      env: {},
      fileExists: async () => false,
    },
  )

  // Assert
  assert.deepEqual(table.calls, [])
  assert.deepEqual(status, {
    ready: false,
    missing: [
      'The opened workspace has no root Cargo.toml. If a folder below it holds one, declare that folder as cargoFolder (API 1.66).',
    ],
    hasCargoManifest: false,
    executables: {},
  })
})

// protects=a repository without a root Cargo.toml runs the crate whose folder is declared, and a wrong folder gets the planner's refusal instead of a toolchain gap; fails_when=the root's manifest is still asked for
test('a declared cargoFolder needs no root Cargo.toml', async () => {
  // Arrange
  const table = tableProbe(READY_MAC)

  // Act
  const status = await probeRustToolchain(
    '/repo',
    new AbortController().signal,
    {
      cargoFolder: 'packages/compiler',
      probe: table.probe,
      platform: 'darwin',
      home: '/Users/learner',
      env: {},
      fileExists: async () => false,
    },
  )

  // Assert
  assert.equal(status.ready, true)
  assert.deepEqual(status.missing, [])
})

// protects=a Windows editor reads rust-test not ready with one sentence saying this version does not run Rust tests there, before any stat or tool probe, so no run starts without Cargo's environment, and it states no root Cargo.toml fact it never read; fails_when=Windows probes the tools and reads ready, stats the workspace first, or claims hasCargoManifest false; no_claim=a later version's Windows support
test('a Windows editor reads not ready without probing a tool or reading a file', async () => {
  // Arrange
  const table = tableProbe(READY_MAC)
  const statted: string[] = []

  // Act
  const status = await probeRustToolchain(
    'C:\\repo',
    new AbortController().signal,
    {
      probe: table.probe,
      platform: 'win32',
      home: 'C:\\Users\\learner',
      env: {},
      fileExists: async (path) => {
        statted.push(path)
        return true
      },
    },
  )

  // Assert
  assert.deepEqual(status, {
    ready: false,
    missing: [
      'Rust test runs are not available on Windows in this version of Codebook.',
    ],
    executables: {},
  })
  assert.deepEqual(table.calls, [])
  assert.deepEqual(statted, [])
})

// protects=the formatters come from the sysroot the workspace's own rustc names (rust-toolchain.toml honored), asked in the workspace folder; fails_when=the sysroot is read elsewhere or its answer ignored; no_claim=rustup's toolchain resolution
test('the formatters come from the sysroot the workspace rustc names', async (context) => {
  // Arrange
  const sysroot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-sysroot-')),
  )
  context.after(() => removeTestFolder(sysroot))
  const etc = join(sysroot, 'lib', 'rustlib', 'etc')
  await mkdir(etc, { recursive: true })
  await writeFile(join(etc, 'lldb_lookup.py'), '\n')
  const cwds: string[] = []
  const probe: RustToolProbe = async (_program, _args, cwd) => {
    cwds.push(cwd)
    return { ok: true, stdout: `${sysroot}\n` }
  }

  // Act
  const commands = await resolveWorkspaceRustPrettyPrinter(
    'rustc',
    '/repo',
    new AbortController().signal,
    { probe, platform: 'darwin' },
  )

  // Assert
  assert.deepEqual(cwds, ['/repo'])
  assert.deepEqual(commands?.initCommands, [
    `command script import "${join(etc, 'lldb_lookup.py')}"`,
  ])
})
