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
  const oversizedArgs = ['a'.repeat(600), 'b'.repeat(600), '--delete-all']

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

test('createRustBinArgSanitizer masks positional identifiers fail-closed (including short lowercase words like northwind) while keeping known subcommands, public format flags, and bare flags readable', () => {
  // Arrange
  const hideRoots = (text: string) =>
    text.replaceAll('/Users/dev/repo', '<workspace>')
  const args = [
    'list',
    '--format=json',
    '--api-key=inline-val-1',
    '--token:colon-val-2',
    '--token=',
    '--tenant=northwind',
    '--password',
    'pw-next-val',
    'acct-998811',
  ]

  // Act
  const sanitize = createRustBinArgSanitizer(hideRoots, args)
  const plainOnly = createRustBinArgSanitizer(hideRoots, [
    'list',
    '--format',
    'json',
    '--no-color',
  ])
  const positionalShortWord = createRustBinArgSanitizer(hideRoots, [
    'lookup',
    'northwind',
  ])
  const unknownFormatValue = createRustBinArgSanitizer(hideRoots, [
    'list',
    '--format',
    'acme',
  ])
  const shortAndAfterDashDash = createRustBinArgSanitizer(hideRoots, [
    'list',
    '--tenant=Q7',
    '-kZ9',
    '-p=W8',
    '-q=',
    `-mA\u2028B`,
    '--',
    '--client-4829',
    '--token=val-a',
    '--format',
    'json',
    'X9',
  ])
  const secretFlagBeforeDashDash = createRustBinArgSanitizer(hideRoots, [
    '--token',
    '--',
    '--format',
    'json',
  ])

  // Assert
  assert.equal(plainOnly, hideRoots)
  assert.equal(
    sanitize(
      'root=/Users/dev/repo cmd=list fmt=json k=inline-val-1 t=colon-val-2 u=northwind p=pw-next-val a=acct-998811',
    ),
    'root=<workspace> cmd=list fmt=json k=[masked] t=[masked] u=[masked] p=[masked] a=[masked]',
  )
  assert.equal(positionalShortWord('customer=northwind'), 'customer=[masked]')
  assert.equal(unknownFormatValue('target=acme'), 'target=[masked]')
  assert.equal(
    shortAndAfterDashDash(
      `t=Q7 rawS=-kZ9 parsedS=Z9 rawEq=-p=W8 parsedEq=W8 empty=-q= status=ok lineSep=A\u2028B id=--client-4829 raw=--token=val-a val=val-a f=--format v=json p=X9 sep=--`,
    ),
    't=[masked] rawS=[masked] parsedS=[masked] rawEq=[masked] parsedEq=[masked] empty=[masked] status=ok lineSep=[masked] id=[masked] raw=[masked] val=[masked] f=[masked] v=[masked] p=[masked] sep=--',
  )
  assert.equal(
    secretFlagBeforeDashDash('fmt=json flag=--format sep=--'),
    'fmt=[masked] flag=[masked] sep=[masked]',
  )
})

test('formatRustBinArgsForModal stops arming secret-flag next-arg masking after -- and createRustBinArgSanitizer masks root-hidden secret values and pending-flag bare-flag shapes', () => {
  // Arrange
  const hideRoots = (text: string) =>
    text
      .replaceAll('/Users/dev/repo', '<workspace>')
      .replaceAll('/Users/dev', '~')

  // Act — modal preview after `--` shows positional args verbatim (no fake `[masked]` hiding `--delete-all`)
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
  // Act — token immediately after `--format` (`--sample-id`) is masked despite bare-flag shape
  const sanitizePendingFlag = createRustBinArgSanitizer(hideRoots, [
    'list',
    '--format',
    '--sample-id',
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
  assert.equal(
    sanitizePendingFlag('cmd=list out=--sample-id'),
    'cmd=list out=[masked]',
  )
})
