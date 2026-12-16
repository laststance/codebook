import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  RUST_BIN_ARG_MAX_CHARS,
  RUST_BIN_ARGS_MAX_BYTES,
  RUST_BIN_MAX_ARGS,
  RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS,
} from '../constants'
import { rustBinConfigSchema } from '../rustBinConfigSchemas'
import { cargoBinSelectionArgs } from '../utils/cargoBinSelectionArgs'
import { formatRustBinArgsForModal } from '../utils/formatRustBinArgsForModal'

const VALID_HASH = 'a'.repeat(64)

const VALID_BOOK = {
  bookId: 'book-1',
  revision: 1,
  nodeId: 'node-1',
  anchorIndex: 0,
}

function validConfig(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    adapter: 'cargo-bin',
    book: VALID_BOOK,
    package: 'fallow-cli',
    bin: 'fallow',
    args: ['list', '--format', 'json'],
    source: {
      path: 'crates/cli/src/list.rs',
      hash: VALID_HASH,
      line: 46,
      column: 1,
    },
    inspections: [{ path: 'opts', mode: 'value', required: true }],
    ...overrides,
  }
}

test('rustBinConfigSchema accepts a valid Cargo binary configuration with defaults', () => {
  // Arrange
  const input = {
    version: 1,
    adapter: 'cargo-bin',
    book: VALID_BOOK,
    source: { path: 'src/main.rs', hash: VALID_HASH, line: 10, column: 1 },
    inspections: [{ path: 'opts', mode: 'value', required: true }],
  }

  // Act
  const parsed = rustBinConfigSchema.safeParse(input)

  // Assert
  assert.equal(parsed.success, true)
  if (parsed.success) {
    assert.deepEqual(parsed.data.args, [])
    assert.equal(parsed.data.cwd, '.')
    assert.equal(parsed.data.source.column, 1)
  }
})

test('rustBinConfigSchema rejects NUL and ASCII control characters in CLI arguments', () => {
  // Arrange
  const withNul = validConfig({ args: ['list\0--all'] })
  const withNewline = validConfig({ args: ['list\n--all'] })
  const withTab = validConfig({ args: ['list\titem'] })

  // Act / Assert
  assert.equal(rustBinConfigSchema.safeParse(withNul).success, false)
  assert.equal(rustBinConfigSchema.safeParse(withNewline).success, false)
  assert.equal(rustBinConfigSchema.safeParse(withTab).success, false)
})

test('rustBinConfigSchema enforces arg count, per-arg length, and total UTF-8 byte bounds', () => {
  // Arrange
  const tooMany = validConfig({
    args: Array.from({ length: RUST_BIN_MAX_ARGS + 1 }, (_, i) => `a${i}`),
  })
  const tooLongArg = validConfig({
    args: ['x'.repeat(RUST_BIN_ARG_MAX_CHARS + 1)],
  })
  const tooManyBytes = validConfig({
    args: Array.from({ length: 10 }, () => 'x'.repeat(900)),
  })
  const atByteLimit = validConfig({
    args: Array.from({ length: 8 }, () => 'x'.repeat(1024)),
  })

  // Act / Assert
  assert.equal(rustBinConfigSchema.safeParse(tooMany).success, false)
  assert.equal(rustBinConfigSchema.safeParse(tooLongArg).success, false)
  assert.equal(
    Buffer.byteLength(tooManyBytes.args.join(''), 'utf8') >
      RUST_BIN_ARGS_MAX_BYTES,
    true,
  )
  assert.equal(rustBinConfigSchema.safeParse(tooManyBytes).success, false)
  assert.equal(rustBinConfigSchema.safeParse(atByteLimit).success, true)
})

test('rustBinConfigSchema rejects absolute, backslash, or parent-traversing cwd paths', () => {
  // Arrange / Act / Assert
  assert.equal(
    rustBinConfigSchema.safeParse(validConfig({ cwd: '/etc' })).success,
    false,
  )
  assert.equal(
    rustBinConfigSchema.safeParse(validConfig({ cwd: '../outside' })).success,
    false,
  )
  assert.equal(
    rustBinConfigSchema.safeParse(validConfig({ cwd: 'crates\\cli' })).success,
    false,
  )
  assert.equal(
    rustBinConfigSchema.safeParse(validConfig({ cwd: 'crates/cli' })).success,
    true,
  )
})

test('formatRustBinArgsForModal masks inline and next-arg secret values, hides private roots, and preserves arg boundaries', () => {
  // Arrange
  const hideRoots = (text: string) =>
    text.replaceAll('/Users/secret/project', '.')

  // Act
  const formatted = formatRustBinArgsForModal(
    [
      'list',
      '--api-key=super-secret-value',
      '--token',
      'next-arg-secret',
      '/Users/secret/project/crates/cli',
      'arg with spaces',
    ],
    hideRoots,
  )

  // Assert
  assert.equal(formatted.includes('super-secret-value'), false)
  assert.equal(formatted.includes('next-arg-secret'), false)
  assert.equal(formatted.includes('/Users/secret/project'), false)
  assert.equal(
    formatted,
    ', 6 arguments ["list", "--api-key=[masked]", "--token", [masked], "./crates/cli", "arg with spaces"]',
  )
})

test('formatRustBinArgsForModal omits empty args cleanly and truncates oversized previews to the modal bound', () => {
  // Arrange
  const identity = (text: string) => text
  const manyArgs = Array.from({ length: 20 }, (_, i) => `argument-number-${i}`)

  // Act
  const empty = formatRustBinArgsForModal([], identity)
  const long = formatRustBinArgsForModal(manyArgs, identity)

  // Assert
  assert.equal(empty, '')
  assert.equal(long.startsWith(', 20 arguments ['), true)
  const preview = long.slice(', 20 arguments '.length)
  assert.equal(preview.length <= RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS, true)
})

test('cargoBinSelectionArgs adds package, bin, and per-package profile.dev debuginfo overrides including macOS split-debuginfo', () => {
  // Arrange
  const plan = {
    packageName: 'fallow-cli',
    bin: { name: 'fallow', srcRealPath: '/repo/crates/cli/src/main.rs' },
    debugInfoPackages: ['fallow-cli', 'fallow-core'],
  }

  // Act
  const macArgs = cargoBinSelectionArgs(plan, 'darwin')
  const linuxArgs = cargoBinSelectionArgs(plan, 'linux')

  // Assert
  assert.deepEqual(macArgs, [
    '--package',
    'fallow-cli',
    '--bin',
    'fallow',
    '--config',
    'profile.dev.package.fallow-cli.debug=true',
    '--config',
    'profile.dev.package.fallow-cli.strip="none"',
    '--config',
    'profile.dev.package.fallow-cli.split-debuginfo="unpacked"',
    '--config',
    'profile.dev.package.fallow-core.debug=true',
    '--config',
    'profile.dev.package.fallow-core.strip="none"',
    '--config',
    'profile.dev.package.fallow-core.split-debuginfo="unpacked"',
  ])
  assert.equal(
    linuxArgs.some((arg) => arg.includes('split-debuginfo')),
    false,
  )
})
