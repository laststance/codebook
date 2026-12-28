import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS } from '../constants'
import { StudyError } from '../errors'
import { rustBinConfigSchema } from '../rustBinConfigSchemas'
import { cargoBinSelectionArgs } from '../utils/cargoBinSelectionArgs'
import { formatRustBinArgsForModal } from '../utils/formatRustBinArgsForModal'
import { createRustBinArgSanitizer } from '../utils/maskRustBinArgValues'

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
    package: 'pantry-cli',
    bin: 'pantry',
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

test('rustBinConfigSchema enforces arg count, per-arg length, total UTF-8 byte bounds, and leading-underscore binary names', () => {
  // Arrange — hard-coded spec boundaries (max 32 args, max 1,024 chars/arg, max 8,192 total UTF-8 bytes)
  const tooMany = validConfig({
    args: Array.from({ length: 33 }, (_, i) => `a${i}`),
  })
  const tooLongArg = validConfig({
    args: ['x'.repeat(1_025)],
  })
  const tooManyMultibyteUtf8 = validConfig({
    // 3 * 1,024 Japanese chars = 9,216 UTF-8 bytes (> 8,192) while staying under 1,024 chars per arg.
    args: Array.from({ length: 3 }, () => 'あ'.repeat(1_024)),
  })
  const atByteLimit = validConfig({
    args: Array.from({ length: 8 }, () => 'x'.repeat(1_024)),
  })
  const leadingUnderscoreBin = validConfig({ bin: '_cli' })
  const leadingHyphenBin = validConfig({ bin: '-cli' })

  // Act / Assert
  assert.equal(rustBinConfigSchema.safeParse(tooMany).success, false)
  assert.equal(rustBinConfigSchema.safeParse(tooLongArg).success, false)
  assert.equal(
    Buffer.byteLength(tooManyMultibyteUtf8.args.join(''), 'utf8'),
    9_216,
  )
  assert.equal(
    rustBinConfigSchema.safeParse(tooManyMultibyteUtf8).success,
    false,
  )
  assert.equal(rustBinConfigSchema.safeParse(atByteLimit).success, true)
  assert.equal(
    rustBinConfigSchema.safeParse(leadingUnderscoreBin).success,
    true,
  )
  assert.equal(rustBinConfigSchema.safeParse(leadingHyphenBin).success, false)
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

test('formatRustBinArgsForModal renders every argument in full within the modal bound and refuses oversized lists instead of hiding trailing flags', () => {
  // Arrange
  const identity = (text: string) => text
  const manyArgs = Array.from({ length: 20 }, (_, i) => `argument-number-${i}`)
  const longSecretWithTrailingFlag = ['--token', 's'.repeat(900), '--dry-run']
  const oversizedArgs = ['x'.repeat(600), 'y'.repeat(600), '--delete-all']

  // Act
  const empty = formatRustBinArgsForModal([], identity)
  const full = formatRustBinArgsForModal(manyArgs, identity)
  const maskedSecret = formatRustBinArgsForModal(
    longSecretWithTrailingFlag,
    identity,
  )

  // Assert — every argument shown in full, never silently truncated
  assert.equal(empty, '')
  assert.equal(full.startsWith(', 20 arguments ['), true)
  assert.equal(full.includes('"argument-number-19"'), true)
  const preview = full.slice(', 20 arguments '.length)
  assert.equal(preview.length <= RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS, true)
  assert.equal(maskedSecret, ', 3 arguments ["--token", [masked], "--dry-run"]')
  assert.throws(
    () => formatRustBinArgsForModal(oversizedArgs, identity),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_SOURCE_REFUSED' &&
      error.details?.reason === 'args-preview-too-long' &&
      error.details?.sideEffects === 'none',
  )
})

test('cargoBinSelectionArgs adds package, bin, and per-package profile.dev debuginfo overrides including macOS split-debuginfo', () => {
  // Arrange
  const plan = {
    packageName: 'pantry-cli',
    manifestPath: '/repo/crates/cli/Cargo.toml',
    cargoFeatures: {},
    bin: {
      kind: 'bin' as const,
      name: 'pantry',
      srcRealPath: '/repo/crates/cli/src/main.rs',
    },
    debugInfoPackages: ['pantry-cli', 'pantry-core'],
    stopDependencies: [],
  }

  // Act
  const macArgs = cargoBinSelectionArgs(plan, 'darwin')
  const linuxArgs = cargoBinSelectionArgs(plan, 'linux')

  // Assert
  assert.deepEqual(macArgs, [
    '--package',
    'pantry-cli',
    '--bin',
    'pantry',
    '--config',
    'profile.dev.package.pantry-cli.debug=true',
    '--config',
    'profile.dev.package.pantry-cli.strip="none"',
    '--config',
    'profile.dev.package.pantry-cli.opt-level=0',
    '--config',
    'profile.dev.package.pantry-cli.split-debuginfo="unpacked"',
    '--config',
    'profile.dev.package.pantry-core.debug=true',
    '--config',
    'profile.dev.package.pantry-core.strip="none"',
    '--config',
    'profile.dev.package.pantry-core.opt-level=0',
    '--config',
    'profile.dev.package.pantry-core.split-debuginfo="unpacked"',
  ])
  assert.equal(
    linuxArgs.some((arg) => arg.includes('split-debuginfo')),
    false,
  )
})

// protects=what a program was told to do is often what the learner asks about, and a secret among its arguments shows nowhere; fails_when=an ordinary word is hidden, or a value whose flag, name or shape says secret is not
test('createRustBinArgSanitizer masks the arguments that say they are secret and keeps every other one readable', () => {
  // Arrange — credential-shaped texts are built here, so that no secret scan reads them in this file.
  const randomKey = ['q7RzT0aX', 'b93LkVw2', 'MnY4pS1d'].join('')
  const lowercaseKey = ['k3v9x2m7', 'q4z8w1n6', 'b5c0'].join('')
  const dividedKey = ['x9-Kq2_L', 'm7Zt4-Rb', '8Vw1_Np3'].join('')
  const hexadecimalKey = 'abcdef0123456789'.repeat(2)
  const providerKey = `ghp_${'a1B2'.repeat(9)}`
  const shown = (args: string[], text: string) =>
    createRustBinArgSanitizer((value) => value, args)(text)

  // Act / Assert — ordinary arguments, wherever they stand
  const plain = [
    'run',
    'plum',
    '--tenant=northwind',
    '--format',
    'acme',
    '-kZ9',
    '--filter',
    'MyComponentWithVersion2Extended',
    '2026-12-25-report-v2-final',
    '0b0f6b0e-4d2c-4c7a-9a53-1f1f2b7c8d90',
    'https://example.com/a?b=c',
    '--',
    'crates/types',
  ]
  assert.equal(shown(plain, plain.join(' ')), plain.join(' '))

  // Act / Assert — by the name of the flag or of the value
  assert.equal(shown(['--token', 'abc'], 'run abc'), 'run [masked]')
  assert.equal(shown(['--password=abc'], 'run abc'), 'run [masked]')
  assert.equal(shown(['--token:abc'], 'run abc'), 'run [masked]')
  assert.equal(shown(['-token', 'abc'], 'run abc'), 'run [masked]')
  assert.equal(shown(['--db.password', 'abc'], 'run abc'), 'run [masked]')
  assert.equal(shown(['--db.password=abc'], 'run abc'), 'run [masked]')
  assert.equal(shown(['API_KEY=abc'], 'run abc'), 'run [masked]')
  assert.equal(shown(['-H', 'X-Api-Key: abc'], 'run abc'), 'run [masked]')
  assert.equal(shown(['--token', '--key=abc'], 'run abc'), 'run [masked]')
  // Parsers differ in whether `--` ends the wait for a value; the sign itself stays.
  assert.equal(shown(['--token', '--', 'abc'], '-- abc'), '-- [masked]')
  assert.equal(shown(['--', '--token', 'abc'], 'run abc'), 'run [masked]')
  // A flag without a value masks nothing.
  assert.equal(shown(['--token=', 'plum'], 'run plum ='), 'run plum =')

  // Act / Assert — by the shape of the value
  for (const secret of [
    randomKey,
    lowercaseKey,
    dividedKey,
    hexadecimalKey,
    providerKey,
  ]) {
    assert.equal(shown(['use', secret], `use ${secret}`), 'use [masked]')
    assert.equal(shown([`--user=${secret}`], `is ${secret}`), 'is [masked]')
    // The program gets the value without the flag it is attached to.
    assert.equal(shown([`-k${secret}`], `is ${secret}`), 'is [masked]')
  }
})

// protects=a program takes a secret out of the argument it stands in and prints it alone; fails_when=only the whole argument, or only a value right after the first `=`, is masked
test('createRustBinArgSanitizer masks a secret that stands inside an argument, also when the program prints it alone', () => {
  // Arrange
  const shown = (args: string[], text: string) =>
    createRustBinArgSanitizer((value) => value, args)(text)
  const holders = [
    '--env=API_KEY=plain-word',
    '--header=Authorization: Bearer plain-word',
    'Authorization: Bearer plain-word',
    '--config=db.password="plain-word"',
    '{"name":"acme","token":"plain-word"}',
    'https://example.com/a?b=c&token=plain-word',
    ['postgres://acme', 'plain-word@localhost:5432/db'].join(':'),
  ]

  // Act
  const read = holders.map((holder) => shown(['use', holder], 'use plain-word'))

  // Assert
  assert.deepEqual(
    read,
    holders.map(() => 'use [masked]'),
  )
  // What stands before the secret, and a short piece, says nothing secret.
  assert.equal(
    shown(
      [['postgres://acme', 'plain-word@localhost:5432/db'].join(':')],
      'acme, localhost',
    ),
    'acme, localhost',
  )
  assert.equal(shown(['--password=a b c'], 'a cab'), 'a cab')
  // A Rust path divides its parts with two colons and names no value.
  assert.equal(
    shown(['auth::session::restores'], 'session::restores ok'),
    'session::restores ok',
  )
})

test('formatRustBinArgsForModal shows an option behind a secret flag after --, and createRustBinArgSanitizer masks root-hidden secret values', () => {
  // Arrange
  const hideRoots = (text: string) =>
    text
      .replaceAll('/Users/dev/repo', '<workspace>')
      .replaceAll('/Users/dev', '~')

  // Act — the name of an option is never taken for the value of the flag before it
  const modalAfterDashDash = formatRustBinArgsForModal(
    ['--', '--token', '--delete-all', '/Users/dev/repo/file.txt'],
    hideRoots,
  )
  // Act — sanitizer masks root-hidden `/Users/dev/repo/secret` as `<workspace>/secret` without masking bare `<workspace>`
  const sanitizeRootHidden = createRustBinArgSanitizer(hideRoots, [
    '--token',
    '/Users/dev/repo/secret-path',
    '--api-key',
    '/Users/dev/repo',
  ])

  // Assert
  assert.equal(
    modalAfterDashDash,
    ', 4 arguments ["--", "--token", "--delete-all", "<workspace>/file.txt"]',
  )
  assert.equal(
    sanitizeRootHidden(
      'leaked=/Users/dev/repo/secret-path safe=/Users/dev/repo/src/main.rs',
    ),
    'leaked=[masked] safe=<workspace>/src/main.rs',
  )
})
