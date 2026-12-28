import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildSwiftEnvironment } from '../utils/buildSwiftEnvironment'
import type { ToolProbe } from '../utils/lldbToolProbe'
import { probeSwiftToolchain } from '../utils/resolveSwiftToolchain'

/** What one fake probe answers. */
type ProbeAnswer = { ok: boolean; stdout: string; timedOut?: boolean }

const XCODE = '/Applications/Xcode.app/Contents/Developer'
const SWIFTC = `${XCODE}/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc`

/** The answers of a Mac with Xcode and Developer Mode on, keyed by `<program> <arguments>`. */
const READY_MAC: Record<string, ProbeAnswer> = {
  '/usr/bin/xcode-select -p': { ok: true, stdout: XCODE },
  '/usr/bin/xcrun --find swiftc': { ok: true, stdout: SWIFTC },
  '/usr/bin/xcrun --find clang': {
    ok: true,
    stdout: `${XCODE}/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang`,
  },
  '/usr/bin/xcrun --find lldb-dap': {
    ok: true,
    stdout: `${XCODE}/usr/bin/lldb-dap`,
  },
  [`${SWIFTC} --version`]: {
    ok: true,
    stdout:
      'swift-driver version: 1.168.6 Apple Swift version 6.4.4 (swiftlang-6.4.4.3.6 clang-2100.5.3.3)\nTarget: arm64-apple-macosx27.3.0',
  },
  [`${XCODE}/usr/bin/lldb-dap --version`]: {
    ok: true,
    stdout:
      'lldb-dap: LLVM (http://llvm.org/):\n  LLVM version 21.0.0\nliblldb: lldb-2103.0.37.1',
  },
  '/usr/sbin/DevToolsSecurity -status': {
    ok: true,
    stdout: 'Developer mode is currently enabled.',
  },
}

/** Probes a repository with Swift files on a Mac that answers from the table, and lists the programs it started. */
async function probeWith(
  answers: Record<string, ProbeAnswer>,
  options: { platform?: NodeJS.Platform; hasSwiftSources?: boolean } = {},
) {
  const calls: string[] = []
  const probe: ToolProbe = async (program, args) => {
    const call = `${program} ${args.join(' ')}`
    calls.push(call)
    return answers[call] ?? { ok: false, stdout: '' }
  }
  const status = await probeSwiftToolchain(
    '/repo',
    new AbortController().signal,
    {
      probe,
      platform: options.platform ?? 'darwin',
      // As Apple ships it: the compiler's name is a link, and the program behind it acts by the name it was called by.
      canonicalizePath: async (path) =>
        path.replace(/\/swiftc$/, '/swift-frontend'),
      hasSwiftSources: async () => options.hasSwiftSources ?? true,
    },
  )
  return { status, calls }
}

// Protects from: a ready Mac is refused, or the run starts another debugger than the one that was checked.
test('a Mac with Xcode and Developer Mode reads ready with the versions of its tools', async () => {
  // Act
  const { status } = await probeWith(READY_MAC)

  // Assert
  assert.deepEqual(status, {
    ready: true,
    missing: [],
    hasSwiftSources: true,
    developerMode: 'enabled',
    swiftVersion:
      'Apple Swift version 6.4.4 (swiftlang-6.4.4.3.6 clang-2100.5.3.3)',
    lldbDapVersion: 'LLVM version 21.0.0 (lldb-2103.0.37.1)',
    tools: {
      developerDirectory: '/Applications/Xcode.app/Contents/Developer',
      toolchain:
        '/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr',
      lldbDap: '/Applications/Xcode.app/Contents/Developer/usr/bin/lldb-dap',
    },
  })
})

// Protects from: a debugger launch that waits for a password dialog.
test('a Mac with Developer Mode off is not ready and names the setting', async () => {
  // Act
  const { status } = await probeWith({
    ...READY_MAC,
    '/usr/sbin/DevToolsSecurity -status': {
      ok: true,
      stdout: 'Developer mode is currently disabled.',
    },
  })

  // Assert
  assert.equal(status.ready, false)
  assert.deepEqual(status.missing, [
    'macOS Developer Mode is disabled (`DevToolsSecurity -status`). Run `sudo DevToolsSecurity -enable` or authorize Developer Tools so `lldb-dap` can pause Swift processes without hanging.',
  ])
})

// Protects from: a program of one Xcode debugged by another's lldb-dap, which reads wrong values.
test('a debugger outside the selected developer directory is not used', async () => {
  // Act
  const { status } = await probeWith({
    ...READY_MAC,
    '/usr/bin/xcrun --find lldb-dap': {
      ok: true,
      stdout: '/opt/llvm/bin/lldb-dap',
    },
  })

  // Assert
  assert.equal(status.ready, false)
  assert.deepEqual(status.missing, [
    'The selected developer directory (`xcode-select -p`) holds no `lldb-dap`. Install Xcode or its Command Line Tools (`xcode-select --install`) so `swiftc` and `lldb-dap` are available.',
  ])
  assert.equal(status.tools, undefined)
})

// Protects from: `xcrun` opening the system's install dialog when codebook_status is read on a Mac without developer tools.
test('a Mac without developer tools is told to install them and xcrun is not started', async () => {
  // Act
  const { status, calls } = await probeWith({})

  // Assert
  assert.deepEqual(status.missing, [
    'Install Xcode or its Command Line Tools (`xcode-select --install`) so `swiftc` and `lldb-dap` are available.',
  ])
  assert.deepEqual(calls, ['/usr/bin/xcode-select -p'])
})

// Protects from: a JavaScript project, or another system, paying for developer-tool processes at every codebook_status.
test('another system and a repository without Swift files start no program', async () => {
  // Act
  const linux = await probeWith(READY_MAC, { platform: 'linux' })
  const javascript = await probeWith(READY_MAC, { hasSwiftSources: false })

  // Assert
  assert.deepEqual(linux.status, {
    ready: false,
    missing: [
      "Swift test runs need macOS: this version of Codebook builds and debugs Swift with Apple's developer tools.",
    ],
  })
  assert.deepEqual(javascript.status, {
    ready: false,
    missing: ['The opened repository tracks no .swift file.'],
    hasSwiftSources: false,
  })
  assert.deepEqual([...linux.calls, ...javascript.calls], [])
})

// Protects from: a token of the editor's environment reaching the project's command.
test('the programs of a Swift run get no token of the editor', () => {
  // Act
  const environment = buildSwiftEnvironment({
    PATH: '/usr/bin',
    HOME: '/Users/ada',
    DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer',
    GITHUB_TOKEN: 'secret-of-ada',
  })

  // Assert
  assert.deepEqual(environment, {
    PATH: '/usr/bin',
    HOME: '/Users/ada',
    DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer',
  })
})
