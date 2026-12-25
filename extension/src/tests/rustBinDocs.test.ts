import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  RUST_BIN_API,
  RUST_BIN_END_FAILURE_CODES,
  RUST_BIN_FAILURE_REASONS,
} from '../constants'
import { ERROR_RECOVERY } from '../errors'
import { rustBinHelp } from '../rustBinHelp'
import { explainNodeHistorySchema } from '../schemas'

/** Reads a file shipped inside the extension package (`dist/tests` -> package root). */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

/** Extracts `details.reason` words listed in `(details.reason: a, b, or c)` of an error recovery string. */
function reasonWordsOf(recovery: string): string[] {
  const clause = /\(details\.reason: ([^)]+)\)/.exec(recovery)?.[1] ?? ''
  return clause
    .split(/,\s*(?:or\s+)?/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0)
}

/** Compiled modules that emit `rust-bin` `details.reason` literals. */
const RUST_BIN_RUN_MODULES = [
  'lldbDebugAdapter.js',
  'vscodeRustLldbDebugger.js',
  'ownedRustBinRun.js',
  'ownedLldbRunBase.js',
  'ownedRustRunBase.js',
  'utils/planRustBinExecution.js',
  'utils/checkRustBinCargoConfig.js',
  'utils/buildRustBinBinary.js',
  'utils/resolveCargoFolder.js',
  'utils/rustFileOwners.js',
  'utils/assertStopDependenciesCompiled.js',
  'utils/rustCargoShared.js',
  'utils/sealCargoFolder.js',
  'utils/captureRustBinEnvironment.js',
  'utils/formatRustBinArgsForModal.js',
  'utils/verifyRustBinCwd.js',
  'utils/resolveRustToolchain.js',
  'utils/runRustCommand.js',
  'utils/rustRunShared.js',
]

// pregate-literal: API_VERSION=1.54 rust-bin was introduced in API 1.54 and keeps its historical API 1.54 docs section
test('the README documents Run a Rust binary, Rust binary replay, API 1.54, and every RUST_BIN error code', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const codes = Object.keys(ERROR_RECOVERY).filter((code) =>
    code.startsWith('RUST_BIN_'),
  )

  // Act
  const missingPhrases = [
    '## Run a Rust binary',
    // pregate-literal: API_VERSION=1.54 historical API 1.54 README bullet stays documented
    'API 1.54 is additive:',
    '- **Rust binary replay**: the learning replay of a Rust binary run',
    // pregate-literal: API_VERSION=1.54 rust-bin was introduced in API 1.54 and keeps its historical README line
    'The `rust-bin` profile (Codebook 0.2.177.0, MCP API 1.54)',
    'RUST_BIN_NOT_CONFIRMED',
    'A binary or example whose `required-features` are off is refused by Cargo right after the dialog, before it compiles anything',
    'Codebook · Binary output',
    'Raw positional CLI arguments stay in memory',
    '**Delete saved study…** moves a Rust binary replay to the system Trash (Recycle Bin on Windows), including while it is open',
  ].filter((phrase) => !readme.includes(phrase))
  const missingCodes = codes.filter((code) => !readme.includes(`| \`${code}\``))

  // Assert
  // pregate-literal: API_VERSION=1.54 RUST_BIN_API stays pinned to 1.54
  assert.equal(RUST_BIN_API, '1.54')
  assert.deepEqual(codes, [
    'RUST_BIN_SOURCE_REFUSED',
    'RUST_BIN_NOT_CONFIRMED',
    'RUST_BIN_BUILD_FAILED',
    'RUST_BIN_FAILED',
  ])
  assert.deepEqual(missingPhrases, [])
  assert.deepEqual(missingCodes, [])
})

test('rustBinHelp covers confirmation, build budget, save route, and error anchors without leaking internal work names', () => {
  // Arrange / Act
  const help = rustBinHelp()
  const text = JSON.stringify(help)

  // Assert
  assert.equal(help.profile, 'rust-bin')
  assert.equal(help.adapter, 'cargo-bin')
  // pregate-literal: API_VERSION=1.54 rust-bin help sinceApi stays pinned to 1.54
  assert.equal(help.sinceApi, '1.54')
  assert.equal(help.limits.buildTimeoutMs, 1_200_000)
  assert.equal(help.limits.buildSilenceTimeoutMs, 300_000)
  assert.equal(help.limits.runTimeoutMs, 1_800_000)
  assert.equal(help.anchors.RUST_BIN_FAILED, ERROR_RECOVERY.RUST_BIN_FAILED)
  assert.equal(
    help.anchors.RUST_BIN_NOT_CONFIRMED,
    ERROR_RECOVERY.RUST_BIN_NOT_CONFIRMED,
  )
  assert.match(
    help.walkthrough[2] ?? '',
    /node-server\.output-surface-unavailable/,
  )
  assert.ok(
    help.save.route.some((step) =>
      step.includes(
        'studyOutcome and recordedStudyOutcome never read demonstrated',
      ),
    ),
  )
  assert.doesNotMatch(text, /Cycle \d|Part 2|rust-bins\.v1/)

  // Validate that save.example.arguments parses cleanly against explainNodeHistorySchema once placeholders are substituted.
  const exampleArgs = {
    ...help.save.example.arguments,
    studyId:
      '11111111-1111-4111-8111-111111111111_22222222-2222-4222-8222-222222222222',
    content: {
      ...help.save.example.arguments.content,
      steps: help.save.example.arguments.content.steps.map((step) =>
        step.reference.type === 'stop'
          ? {
              ...step,
              reference: { ...step.reference, sourceHash: 'a'.repeat(64) },
            }
          : step,
      ),
    },
  }
  const parsedExample = explainNodeHistorySchema.safeParse(exampleArgs)
  assert.equal(
    parsedExample.success,
    true,
    parsedExample.success ? '' : parsedExample.error.message,
  )
})

test('rust-bin recovery texts name the exact reason words produced by the rust-bin modules and journal allowlists', async () => {
  // Arrange
  const moduleTexts = await Promise.all(
    RUST_BIN_RUN_MODULES.map((file) =>
      readFile(join(__dirname, '..', file), 'utf8'),
    ),
  )
  const serviceText = await readFile(
    join(__dirname, '..', 'service.js'),
    'utf8',
  )
  const producedText = [...moduleTexts, serviceText].join('\n')
  const recoveries = [
    ERROR_RECOVERY.RUST_BIN_SOURCE_REFUSED,
    ERROR_RECOVERY.RUST_BIN_NOT_CONFIRMED,
    ERROR_RECOVERY.RUST_BIN_BUILD_FAILED,
    ERROR_RECOVERY.RUST_BIN_FAILED,
  ]
  const namedWords = new Set(recoveries.flatMap(reasonWordsOf))

  // Act
  const namedButNeverProduced = [...namedWords].filter(
    (word) => !producedText.includes(`'${word}'`),
  )
  const missingFromAllowlist = [...namedWords].filter(
    (word) => !(RUST_BIN_FAILURE_REASONS as readonly string[]).includes(word),
  )

  // Assert
  assert.ok(namedWords.size >= 29)
  assert.deepEqual(namedButNeverProduced, [])
  assert.deepEqual(missingFromAllowlist, [])
  assert.deepEqual(
    [...RUST_BIN_END_FAILURE_CODES],
    Object.keys(ERROR_RECOVERY).filter((code) => code.startsWith('RUST_BIN_')),
  )
})

test('the bundled skill routes Rust binaries to rust-bin, documents confirmation and saving, and stays within byte caps', async () => {
  // Arrange / Act
  const skillBytes = await readFile(
    join(__dirname, '..', '..', 'skills', 'codebook', 'SKILL.md'),
  )
  const refBytes = await readFile(
    join(
      __dirname,
      '..',
      '..',
      'skills',
      'codebook',
      'references',
      'test-extension-script-runs.md',
    ),
  )
  const skill = skillBytes.toString('utf8')
  const ref = refBytes.toString('utf8')

  // Assert
  assert.ok(
    skillBytes.byteLength <= 9_000,
    `SKILL.md byte size ${skillBytes.byteLength} exceeds 9,000 cap`,
  )
  assert.ok(
    refBytes.byteLength <= 46_080,
    `test-extension-script-runs.md byte size ${refBytes.byteLength} exceeds 46,080 cap`,
  )
  assert.ok(skill.includes('`rust-bin`'))
  // pregate-literal: API_VERSION=1.54 bundled skill heading pins rust-bin introduction API 1.54
  assert.ok(ref.includes('**Rust binary runs (API 1.54).**'))
  assert.ok(ref.includes('**Saving a Rust binary run.**'))
  assert.ok(ref.includes('`codebook://help/rust-bin`'))
  assert.ok(ref.includes('RUST_BIN_NOT_CONFIRMED'))
  assert.ok(ref.includes('codebook_explain_node_history'))
  assert.ok(ref.includes('Codebook · Binary output'))
})
