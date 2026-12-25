import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { runPackageCommand } from '../utils/runPackageCommand.mjs'

const extension = fileURLToPath(new URL('../../', import.meta.url))

/** A measured baseline with no allowance: the fixture sources start with no finding. Fallow accepts it only with the limits and the ignored files of the run ({@link FIXTURE_FALLOW_SETTINGS}), and reads `30` and `30.0` as different limits, so the text is Fallow's own. */
const EMPTY_BASELINE = `{
  "version": 4,
  "health": {
    "settings": {
      "mode": "identity",
      "production": false,
      "type_aware": false,
      "thresholds": {
        "max_cyclomatic": 20,
        "max_cognitive": 15,
        "max_crap": 30.0,
        "max_file_lines": 0,
        "max_unit_size": 60,
        "cyclomatic_policy": "standard",
        "threshold_overrides": [],
        "ignore": [
          "src/tests/**"
        ],
        "crap_coverage": "estimate",
        "inline_threshold_overrides": true
      }
    },
    "identity_finding_counts": {},
    "runtime_coverage_findings": [],
    "target_keys": []
  }
}
`

/** The fixture's compiler settings: the extension's layout (`src` compiled to `dist` with source maps). */
const FIXTURE_TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: 'ES2023',
    module: 'Node16',
    moduleResolution: 'Node16',
    strict: true,
    sourceMap: true,
    skipLibCheck: true,
    types: ['node'],
    rootDir: 'src',
    outDir: 'dist',
  },
  include: ['src/**/*.ts'],
})

/** The fixture's Fallow settings: its own sources only, with tests outside health as in the extension. */
const FIXTURE_FALLOW_SETTINGS = JSON.stringify({
  entry: ['src/**/*.ts'],
  ignorePatterns: ['dist/**', 'scripts/**'],
  health: { ignore: ['src/tests/**'] },
})

/** A module and its test file: one passing test and one declared skip. */
const PASSING_SOURCES = {
  'src/amount.ts': `export function describeAmount(amount: number): string {
  return amount > 0 ? 'positive' : 'not positive'
}
`,
  'src/tests/amount.test.ts': `import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeAmount } from '../amount.js'

test('describes a positive amount', () => {
  assert.equal(describeAmount(3), 'positive')
})

test('reads a missing drive', { skip: 'no such drive on this host' }, () => {})
`,
}

/** Hashes text as the reference records its files. @example sha256('24.22.1\n') // => 'd9f31874…' */
function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

/** Gives one function body 21 separate branches, one more than the cyclomatic limit of 20 allows. @example branchyBody() // => "  if (value === 1) return 'v1'\n…" */
function branchyBody() {
  return Array.from(
    { length: 21 },
    (_, index) => `  if (value === ${index + 1}) return 'v${index + 1}'`,
  ).join('\n')
}

/**
 * Writes a Git repository shaped like this one: `extension/` with package inputs, a copy of the checker and its helpers, the extension's installed tools, and a measured reference that matches the fixture's own settings and baseline.
 * @param context - The test context, which removes the fixture afterward.
 * @param files - Files relative to the repository that replace or extend the passing fixture, such as `extension/.c8rc.json`.
 * @returns `{ repository, root, temporary }`: the repository, its `extension` directory, and the empty directory the checker receives as its temporary directory.
 * @example
 * const fixture = await createFixture(context, { 'extension/src/extra.ts': 'export const extra = 1\n' })
 */
async function createFixture(context, files = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-health-fixture-'))
  // A Git fixture's removal can meet ENOTEMPTY for a moment on macOS (F561), so it is retried as Node allows.
  context.after(() =>
    rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  )
  const repository = join(directory, 'repository'),
    root = join(repository, 'extension'),
    temporary = join(directory, 'temporary')
  for (const part of ['src/tests', 'scripts', 'patches', 'skills'])
    await mkdir(join(root, part), { recursive: true })
  await mkdir(temporary)
  const sources = Object.entries(PASSING_SOURCES).map(([path, text]) => [
    `extension/${path}`,
    text,
  ])
  const written = {
    '.gitignore': '**/node_modules\n**/dist/\n**/.fallow/\n',
    '.node-version': await readFile(
      join(extension, '../.node-version'),
      'utf8',
    ),
    'extension/package.json': JSON.stringify({
      name: 'health-fixture',
      private: true,
      scripts: { build: 'tsc -p tsconfig.json' },
    }),
    'extension/pnpm-lock.yaml': 'fixture\n',
    'extension/pnpm-workspace.yaml': 'fixture\n',
    'extension/README.md': 'fixture\n',
    'extension/tsconfig.json': FIXTURE_TSCONFIG,
    'extension/.c8rc.json': await readFile(
      join(extension, '.c8rc.json'),
      'utf8',
    ),
    'extension/.fallowrc.json': FIXTURE_FALLOW_SETTINGS,
    'extension/fallow-health-measured-baseline.json': EMPTY_BASELINE,
    ...Object.fromEntries(sources),
    ...files,
  }
  for (const [path, text] of Object.entries(written)) {
    await mkdir(dirname(join(repository, path)), { recursive: true })
    await writeFile(join(repository, path), text)
  }
  await cp(
    join(extension, 'scripts/checkHealth.mjs'),
    join(root, 'scripts/checkHealth.mjs'),
  )
  await cp(join(extension, 'scripts/utils'), join(root, 'scripts/utils'), {
    recursive: true,
  })
  await symlink(
    join(extension, 'node_modules'),
    join(root, 'node_modules'),
    'junction',
  )
  await writeReference(repository, {})
  await runPackageCommand('git', ['init', '--quiet'], repository)
  await runPackageCommand('git', ['add', '.'], repository)
  await runPackageCommand(
    'git',
    [
      '-c',
      'user.name=Codebook Test',
      '-c',
      'user.email=codebook-test@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'fixture',
    ],
    repository,
  )
  return { repository, root, temporary }
}

/**
 * Writes the fixture's measured reference from its settings and baseline as they are now, with the producers of the extension's own reference and this Node.
 * @param repository - The fixture repository.
 * @param changes - Top-level fields that replace the matching reference, such as `{ mode: 'static' }`.
 * @example
 * await writeReference(fixture.repository, { producers: { …, fallow: '3.26.0' } })
 */
async function writeReference(repository, changes) {
  const recorded = JSON.parse(
    await readFile(join(extension, 'fallow-health-reference.json'), 'utf8'),
  )
  const textOf = (path) => readFile(join(repository, path), 'utf8')
  const reference = {
    mode: 'measured-istanbul',
    sourceRevision: 'fixture',
    baseline: {
      file: 'fallow-health-measured-baseline.json',
      sha256: sha256(
        await textOf('extension/fallow-health-measured-baseline.json'),
      ),
    },
    limits: { maxCyclomatic: 20, maxCognitive: 15, maxCrap: 30 },
    producers: { ...recorded.producers, node: process.versions.node },
    settings: {
      '.node-version': sha256(await textOf('.node-version')),
      'extension/.c8rc.json': sha256(await textOf('extension/.c8rc.json')),
      'extension/.fallowrc.json': sha256(
        await textOf('extension/.fallowrc.json'),
      ),
    },
    ...changes,
  }
  await writeFile(
    join(repository, 'extension/fallow-health-reference.json'),
    JSON.stringify(reference, null, 2),
  )
}

/**
 * Runs the fixture's copy of the checker as `pnpm health` would, with the fixture's empty directory as its temporary directory.
 * @param fixture - The fixture of {@link createFixture}.
 * @param arguments_ - The checker's command line.
 * @param environment - Variables that replace the inherited ones.
 * @returns `{ code, stdout, stderr }` once the checker has exited.
 * @example
 * await runChecker(fixture, ['--format', 'json']) // => { code: 1, stdout: '{"kind":"health",…}', stderr: '…' }
 */
function runChecker(fixture, arguments_ = [], environment = {}) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name !== 'NODE_TEST_CONTEXT',
    ),
  )
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(fixture.root, 'scripts/checkHealth.mjs'), ...arguments_],
      {
        cwd: fixture.root,
        env: {
          ...inherited,
          TMPDIR: fixture.temporary,
          TMP: fixture.temporary,
          TEMP: fixture.temporary,
          ...environment,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

/** The line of the checker's stderr that starts with a prefix, or `undefined`. @example lineOf('a\nHealth refused: x\n', 'Health refused:') // => 'Health refused: x' */
function lineOf(text, prefix) {
  return text.split('\n').find((line) => line.startsWith(prefix))
}

/** The run directories the checker left in a temporary directory; the compiler's own `node-compile-cache` is not one. @example await runDirectoriesIn(fixture.temporary) // => [] */
async function runDirectoriesIn(temporary) {
  return (await readdir(temporary)).filter((name) =>
    name.startsWith('codebook-health-'),
  )
}

// Value: protects=the measured gate's budget: `pnpm health`, the gate's health check and the CI health shards score against the baseline retaken on revision 234d7fd13 (Fallow 3.59.1 and Node 24.24.0; findings of src/extension.ts and src/utils/answerDeepWikiQuestion.ts fixed by Cycle 0196 dropped) at cyclomatic 20, cognitive 15 and CRAP 30; fails_when=the reference names another revision or a baseline file whose bytes differ from the retake, or the limits are loosened, so a later baseline would absorb findings the retake did not have; seam=the real reference and the real measured baseline, hashed with CRLF read as LF; no_claim=that the retake itself was measured correctly (its suite and coverage hashes are recorded in the reference and the cycle Issue)
test('the measured gate keeps the budget retaken on revision 234d7fd13 at the 20/15/30 limits', async () => {
  // Arrange
  const reference = JSON.parse(
    await readFile(join(extension, 'fallow-health-reference.json'), 'utf8'),
  )
  const baseline = await readFile(
    join(extension, 'fallow-health-measured-baseline.json'),
    'utf8',
  )

  // Act
  const pinned = {
    mode: reference.mode,
    sourceRevision: reference.sourceRevision,
    baseline: reference.baseline,
    limits: reference.limits,
  }

  // Assert: a baseline taken again from later source, or looser limits, fail here.
  assert.deepEqual(pinned, {
    mode: 'measured-istanbul',
    sourceRevision: '234d7fd1306dbd316e4fe08bf1317dfff2088cc2',
    baseline: {
      file: 'fallow-health-measured-baseline.json',
      sha256:
        'a443d1eae84656157c48d8af907e579a761c14fcb5c316331cf8f435f3b2ea0a',
    },
    limits: { maxCyclomatic: 20, maxCognitive: 15, maxCrap: 30 },
  })
  assert.equal(
    sha256(baseline.replaceAll('\r\n', '\n')),
    'a443d1eae84656157c48d8af907e579a761c14fcb5c316331cf8f435f3b2ea0a',
  )
})

// Value: protects=the measured reference names the three settings files as they are now, so an edit to .fallowrc.json, .c8rc.json or .node-version without a retake fails the ordinary suite, not only the measured gate; fails_when=a settings file changes while the reference keeps its old hash, so `pnpm health`, the gate's health check and the CI health shards all refuse with "The settings differ from the reference" (Cycle 0152 review: an entry added to .fallowrc.json after a retake); seam=the real settings files and the real reference, hashed as the checker hashes them (CRLF read as LF); no_claim=that the baseline was retaken on the new settings
test('the measured reference pins each settings file as it is now, so a settings edit without a retake fails here', async () => {
  // Arrange
  const reference = JSON.parse(
    await readFile(join(extension, 'fallow-health-reference.json'), 'utf8'),
  )
  const repository = join(extension, '..')

  // Act
  const current = {}
  for (const file of Object.keys(reference.settings))
    current[file] = sha256(
      (await readFile(join(repository, file), 'utf8')).replaceAll('\r\n', '\n'),
    )

  // Assert
  assert.deepEqual(Object.keys(reference.settings), [
    '.node-version',
    'extension/.c8rc.json',
    'extension/.fallowrc.json',
  ])
  assert.deepEqual(current, reference.settings)
})

test('a complete passing run reports health and discloses its skipped test', async (context) => {
  // Arrange
  const fixture = await createFixture(context)

  // Act
  const result = await runChecker(fixture)

  // Assert: no finding, the skip is named in the summary and the run's own directory is gone.
  assert.equal(result.code, 0, result.stderr)
  assert.equal(
    lineOf(result.stderr, 'Measured suite:'),
    'Measured suite: 2 tests in 1 files; 1 passed, 1 skipped, 0 todo. Coverage of 1 source files.',
  )
  assert.deepEqual(await runDirectoriesIn(fixture.temporary), [])
})

// Value: protects=a maintainer or CI job that reads the exit of `pnpm health` as the verdict of the current source; fails_when=the measured Fallow runs read or write Fallow's incremental cache in the checkout (`.fallow/`), so a graph cache left by earlier runs decides which functions tests reach and the CRAP estimates of unmatched functions (Cycle 0056 pt3's gate: 35 findings with a reused cache, 0 with a fresh graph, same source); why_new=Cycle 0056 pt3 gate; seam=the fixture checkout's `.fallow` folder after a passing run; no_claim=how Fallow's incremental cache goes stale
test("a measured run leaves no Fallow cache in the checkout, so an earlier run's cache never decides its verdict", async (context) => {
  // Arrange
  const fixture = await createFixture(context)

  // Act
  const result = await runChecker(fixture)

  // Assert: the run passed, and Fallow wrote no cache beside the sources (it read none either: `--no-cache` disables both).
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(
    (await readdir(fixture.root)).filter((name) => name === '.fallow'),
    [],
  )
})

test('a failing test refuses health instead of scoring the coverage of a failed run', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/src/tests/amount.test.ts': `import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeAmount } from '../amount.js'

test('describes a positive amount', () => {
  assert.equal(describeAmount(3), 'negative')
})
`,
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: The suite failed (exit 1); a failed run measures no health.',
  )
  assert.equal(result.stdout, '')
  assert.deepEqual(await runDirectoriesIn(fixture.temporary), [])
})

test('a type error refuses health before any test runs', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/src/amount.ts': `export function describeAmount(amount: number): string {
  return amount
}
`,
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: The typed build failed (exit 2); no coverage is measured for a source that does not build.',
  )
  assert.equal(lineOf(result.stderr, 'Measured suite:'), undefined)
})

test('a compiled test left by a removed source refuses the stale test inventory', async (context) => {
  // Arrange: the compiler never deletes the output of a test whose source is gone.
  const fixture = await createFixture(context)
  await mkdir(join(fixture.root, 'dist/tests'), { recursive: true })
  await writeFile(join(fixture.root, 'dist/tests/removed.test.js'), '')

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: The compiled tests are not the test sources: not compiled [], without a source [removed].',
  )
})

test('a test source the build leaves out refuses the partial test inventory', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/tsconfig.json': JSON.stringify({
      ...JSON.parse(FIXTURE_TSCONFIG),
      exclude: ['src/tests/second.test.ts'],
    }),
    'extension/src/tests/second.test.ts': `import { test } from 'node:test'

test('is never compiled', () => {})
`,
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: The compiled tests are not the test sources: not compiled [second], without a source [].',
  )
})

test('a source edited while the suite runs refuses the mixed evidence', async (context) => {
  // Arrange: the test edits the source it was compiled from.
  const fixture = await createFixture(context, {
    'extension/src/tests/amount.test.ts': `import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { describeAmount } from '../amount.js'

test('describes a positive amount while its source changes', () => {
  appendFileSync(join(__dirname, '../../src/amount.ts'), '// edited\\n')
  assert.equal(describeAmount(3), 'positive')
})
`,
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: The inputs changed while the suite ran, so its coverage would mix two sources: extension/src/amount.ts.',
  )
})

test('a compiled file rewritten while the suite runs refuses the mixed evidence', async (context) => {
  // Arrange: the test rewrites the compiled module, as a rebuild in another terminal would.
  const fixture = await createFixture(context, {
    'extension/src/tests/amount.test.ts': `import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { describeAmount } from '../amount.js'

test('describes a positive amount while its output is rebuilt', () => {
  appendFileSync(join(__dirname, '../amount.js'), '// rebuilt\\n')
  assert.equal(describeAmount(3), 'positive')
})
`,
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: The inputs changed while the suite ran, so its coverage would mix two sources: extension/dist/amount.js.',
  )
})

test('a coverage configuration that drops a source file refuses the coverage map', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/.c8rc.json': JSON.stringify({
      include: ['src/**'],
      exclude: ['src/tests/**', 'src/extra.ts'],
      excludeAfterRemap: true,
      reporter: ['lcov', 'text-summary'],
      reportsDirectory: 'coverage',
    }),
    'extension/src/extra.ts': 'export const extra = 1\n',
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    "Health refused: The coverage map is not this source's: outside the measured sources [], without a record [extension/src/extra.ts].",
  )
})

test('a coverage configuration that measures files outside src refuses the coverage map', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/.c8rc.json': JSON.stringify({
      include: ['src/**', 'scripts/**'],
      exclude: ['src/tests/**'],
      excludeAfterRemap: true,
      reporter: ['lcov', 'text-summary'],
      reportsDirectory: 'coverage',
    }),
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.match(
    lineOf(result.stderr, 'Health refused:'),
    /^Health refused: The coverage map is not this source's: outside the measured sources \[extension\/scripts\/checkHealth\.mjs, .+\], without a record \[\]\.$/,
  )
})

test('a health setting that skips a measured file refuses a report scored partly by estimates', async (context) => {
  // Arrange: c8 measures src/extra.ts, but Fallow never analyzes it, so that coverage would go unused.
  const fixture = await createFixture(context, {
    'extension/.fallowrc.json': JSON.stringify({
      ...JSON.parse(FIXTURE_FALLOW_SETTINGS),
      ignorePatterns: ['dist/**', 'scripts/**', 'src/extra.ts'],
    }),
    'extension/src/extra.ts': 'export const extra = 1\n',
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    "Health refused: Fallow scored 1 of 2 measured files with this run's coverage (model istanbul); the others would fall back to estimates.",
  )
})

test('an executed anonymous callback keeps its estimate and an unexecuted function scores no coverage', async (context) => {
  // Arrange: three functions over the cyclomatic limit; the test runs every branch of the first two.
  const fixture = await createFixture(context, {
    'extension/src/letters.ts': `export function namedLetter(value: number): string {
${branchyBody()}
  return 'none'
}

export function lettersOf(values: number[]): string[] {
  return values.map((value) => {
${branchyBody()}
    return 'none'
  })
}

export function unusedLetter(value: number): string {
${branchyBody()}
  return 'none'
}
`,
    'extension/src/tests/letters.test.ts': `import assert from 'node:assert/strict'
import { test } from 'node:test'

import { lettersOf, namedLetter } from '../letters.js'

const values = Array.from({ length: 22 }, (_, index) => index)

test('names every letter', () => {
  assert.deepEqual(values.map(namedLetter), lettersOf(values))
})
`,
  })

  // Act
  const result = await runChecker(fixture, ['--format', 'json'])

  // Assert: the executed named function is measured (CRAP 22, under the limit, so only its complexity is reported);
  // the executed callback has no coverage record and keeps Fallow's conservative estimate; the unexecuted one scores 0%.
  assert.equal(result.code, 1, result.stderr)
  const findings = JSON.parse(result.stdout).findings.map((finding) => ({
    rule: finding.rule,
    name: finding.details.name,
    line: finding.location.line,
    crap: finding.details.crap,
    source: finding.details.coverage_source,
    percent: finding.details.coverage_pct,
  }))
  assert.deepEqual(findings, [
    {
      rule: 'high-cyclomatic-complexity',
      name: 'namedLetter',
      line: 1,
      crap: undefined,
      source: undefined,
      percent: undefined,
    },
    {
      rule: 'high-cognitive-complexity',
      name: 'namedLetter',
      line: 1,
      crap: undefined,
      source: undefined,
      percent: undefined,
    },
    {
      rule: 'high-cyclomatic-complexity',
      name: '<arrow>',
      line: 27,
      crap: 506,
      source: 'estimated',
      percent: undefined,
    },
    {
      rule: 'high-cognitive-complexity',
      name: '<arrow>',
      line: 27,
      crap: 506,
      source: 'estimated',
      percent: undefined,
    },
    {
      rule: 'high-crap-score',
      name: '<arrow>',
      line: 27,
      crap: 506,
      source: 'estimated',
      percent: undefined,
    },
    {
      rule: 'high-cyclomatic-complexity',
      name: 'unusedLetter',
      line: 53,
      crap: 506,
      source: 'istanbul',
      percent: 0,
    },
    {
      rule: 'high-cognitive-complexity',
      name: 'unusedLetter',
      line: 53,
      crap: 506,
      source: 'istanbul',
      percent: 0,
    },
    {
      rule: 'high-crap-score',
      name: 'unusedLetter',
      line: 53,
      crap: 506,
      source: 'istanbul',
      percent: 0,
    },
  ])
})

// Value: protects=a maintainer who reads why `pnpm health` gave no verdict after a retake or a settings change; fails_when=Fallow refuses the baseline (another limit, another ignored file, another format) and the checker reports only an exit code, because Fallow's error document went to the stdout the checker keeps for itself; why_new=the Fallow 4 update, whose baselines carry the settings they were saved with; seam=the fixture's baseline and its reference; no_claim=Fallow's own wording past the settings it names
test('a baseline saved with other limits refuses health and names the reason', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/fallow-health-measured-baseline.json': EMPTY_BASELINE.replace(
      '"max_crap": 30.0',
      '"max_crap": 40.0',
    ),
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.match(
    lineOf(result.stderr, 'Health refused:'),
    /^Health refused: Fallow health ended with exit 2: failed to apply health baseline fallow-health-measured-baseline\.json: incompatible baseline settings \(thresholds\)\./,
  )
  assert.equal(result.stdout, '')
})

test('findings beyond the measured baseline fail health and leave the baseline unchanged', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/src/letters.ts': `export function namedLetter(value: number): string {
${branchyBody()}
  return 'none'
}
`,
    'extension/src/tests/letters.test.ts': `import assert from 'node:assert/strict'
import { test } from 'node:test'

import { namedLetter } from '../letters.js'

test('names the first letter', () => {
  assert.equal(namedLetter(1), 'v1')
})
`,
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 1, result.stderr)
  assert.match(result.stdout, /namedLetter/)
  assert.equal(
    await readFile(
      join(fixture.root, 'fallow-health-measured-baseline.json'),
      'utf8',
    ),
    EMPTY_BASELINE,
  )
})

/**
 * Writes a module for `NODE_OPTIONS=--import=…` that ends the Fallow run showing the human report at once, before Fallow reads anything; every other process it loads into (the build, the suite, the checked JSON run) goes on.
 * @param fixture - The fixture of {@link createFixture}; the module goes beside its repository.
 * @param ending - The module's last statement, such as `process.exit(3)`.
 * @returns The `NODE_OPTIONS` value that loads the module.
 * @example
 * await endShownReportWith(fixture, "process.kill(process.pid, 'SIGKILL')") // => '--import=file:///tmp/codebook-health-fixture-x1/end-shown-report.mjs'
 */
async function endShownReportWith(fixture, ending) {
  const path = join(dirname(fixture.repository), 'end-shown-report.mjs')
  await writeFile(
    path,
    `const [, script, ...options] = process.argv
if (/[\\\\/]fallow[\\\\/]bin[\\\\/]fallow$/.test(script ?? '') && options[options.indexOf('--format') + 1] === 'human') ${ending}
`,
  )
  return `--import=${pathToFileURL(path).href}`
}

// Value: protects=a maintainer or CI job that reads the exit of `pnpm health` as its verdict; fails_when=the Fallow run that shows the human report is killed by a signal and the checker exits 0, a pass with no report and no checked verdict; why_new=OCR8-3; seam=a module in NODE_OPTIONS that kills that one Fallow run; no_claim=why a real Fallow run would be killed
test(
  'a human report that a signal ends refuses health instead of passing with no verdict',
  {
    skip:
      process.platform === 'win32' &&
      'Windows ends a killed process with an exit code, not a signal',
  },
  async (context) => {
    // Arrange
    const fixture = await createFixture(context)
    const killing = await endShownReportWith(
      fixture,
      "process.kill(process.pid, 'SIGKILL')",
    )

    // Act
    const result = await runChecker(fixture, [], { NODE_OPTIONS: killing })

    // Assert: the checked JSON run passed, but the shown run gave no report, so there is no verdict.
    assert.equal(result.code, 2, result.stderr)
    assert.equal(
      lineOf(result.stderr, 'Health refused:'),
      "Health refused: Fallow's human report ended with signal SIGKILL; its checked JSON run ended with exit 0.",
    )
    assert.equal(result.stdout, '')
    assert.deepEqual(await runDirectoriesIn(fixture.temporary), [])
  },
)

// Value: protects=a maintainer or CI job that reads the exit of `pnpm health` as its verdict; fails_when=the Fallow run that shows the human report crashes with an exit code other than 0 or 1 and the checker passes that code on as if Fallow had given a verdict; why_new=OCR8-3; seam=a module in NODE_OPTIONS that ends that one Fallow run with exit 3; no_claim=which exit codes a real Fallow crash uses
test('a human report that ends with an unexpected exit code refuses health instead of passing the code on', async (context) => {
  // Arrange
  const fixture = await createFixture(context)
  const crashing = await endShownReportWith(fixture, 'process.exit(3)')

  // Act
  const result = await runChecker(fixture, [], { NODE_OPTIONS: crashing })

  // Assert
  assert.equal(result.code, 2, result.stderr)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    "Health refused: Fallow's human report ended with exit 3; its checked JSON run ended with exit 0.",
  )
  assert.equal(result.stdout, '')
})

test('a setting changed after the baseline was taken refuses health', async (context) => {
  // Arrange
  const fixture = await createFixture(context)
  await writeFile(
    join(fixture.root, '.fallowrc.json'),
    JSON.stringify({ ...JSON.parse(FIXTURE_FALLOW_SETTINGS), entry: [] }),
  )

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.match(
    lineOf(result.stderr, 'Health refused:'),
    /^Health refused: The settings differ from the reference: extension\/\.fallowrc\.json is [0-9a-f]{64} here, [0-9a-f]{64} in the reference\.$/,
  )
})

test('a baseline whose bytes differ from its reference refuses health', async (context) => {
  // Arrange
  const fixture = await createFixture(context)
  await writeFile(
    join(fixture.root, 'fallow-health-measured-baseline.json'),
    EMPTY_BASELINE.replace(
      '{}',
      '{ "src/amount.ts\\u0000describeAmount": { "crap_high": { "count": 1 } } }',
    ),
  )

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.match(
    lineOf(result.stderr, 'Health refused:'),
    /^Health refused: fallow-health-measured-baseline\.json is not the baseline fallow-health-reference\.json names: its sha256 is [0-9a-f]{64}, the reference's [0-9a-f]{64}\.$/,
  )
})

test('a producer version the baseline was not measured with refuses health', async (context) => {
  // Arrange
  const fixture = await createFixture(context)
  const { producers } = JSON.parse(
    await readFile(join(fixture.root, 'fallow-health-reference.json'), 'utf8'),
  )
  await writeReference(fixture.repository, {
    producers: { ...producers, fallow: '3.26.0' },
  })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.match(
    lineOf(result.stderr, 'Health refused:'),
    /^Health refused: The producers differ from the reference: fallow is \d+\.\d+\.\d+ here, 3\.26\.0 in the reference\.$/,
  )
})

test('a reference of another measurement refuses health', async (context) => {
  // Arrange
  const fixture = await createFixture(context)
  await writeReference(fixture.repository, { mode: 'static' })

  // Act
  const result = await runChecker(fixture)

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: fallow-health-reference.json is no measured-istanbul reference (its mode is static).',
  )
})

test('an option that would replace the evidence of the run is refused before the build', async (context) => {
  // Arrange
  const fixture = await createFixture(context)

  // Act
  const saving = await runChecker(fixture, ['--save-baseline', 'new.json'])
  const reusing = await runChecker(fixture, ['--coverage', 'old.json'])

  // Assert: neither run built anything or wrote a baseline.
  assert.equal(saving.code, 2)
  assert.match(
    lineOf(saving.stderr, 'Health refused:'),
    /^Health refused: Unknown option '--save-baseline'/,
  )
  assert.equal(reusing.code, 2)
  assert.match(
    lineOf(reusing.stderr, 'Health refused:'),
    /^Health refused: Unknown option '--coverage'/,
  )
  await assert.rejects(stat(join(fixture.root, 'dist')), { code: 'ENOENT' })
  await assert.rejects(stat(join(fixture.root, 'new.json')), { code: 'ENOENT' })
})

test('a test runner filter in NODE_OPTIONS is refused before the build', async (context) => {
  // Arrange
  const fixture = await createFixture(context)

  // Act
  const result = await runChecker(fixture, [], {
    NODE_OPTIONS: '--test-name-pattern=positive',
  })

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: NODE_OPTIONS holds a test runner option (--test-name-pattern=positive); the measured suite runs every test, unfiltered.',
  )
  await assert.rejects(stat(join(fixture.root, 'dist')), { code: 'ENOENT' })
})

// Value: protects=the command line of the sharded measured run: a typo in the shard number or a missing output folder must stop the CI job at once, before a build of several minutes; fails_when=a bad `i/N`, a shard without `--out`, a shard run with a report option, a merge without a folder or a mix of modes starts a build or exits with another code than 2; why_new=Cycle 0094 task 11 (Discussion 185 step 2, eng review R3); seam=the checker's command line in the fixture checkout; no_claim=the sharded run itself (the next tests run it on the fixture)
test('an invalid shard or merge command line is refused before the build', async (context) => {
  // Arrange
  const fixture = await createFixture(context)
  const commandLines = {
    zeroShard: ['--shard', '0/3', '--out', 'out'],
    pastTotal: ['--shard', '4/3', '--out', 'out'],
    notAFraction: ['--shard', 'two', '--out', 'out'],
    noFolder: ['--shard', '1/3'],
    shardWithMerge: ['--shard', '1/3', '--out', 'out', '--merge', 'shards'],
    shardWithFormat: ['--shard', '1/3', '--out', 'out', '--format', 'json'],
    outAlone: ['--out', 'out'],
    missingMergeFolder: ['--merge', 'no-such-folder'],
    compareAlone: ['--compare', 'single.json'],
  }

  // Act
  const results = {}
  for (const [name, commandLine] of Object.entries(commandLines))
    results[name] = await runChecker(fixture, commandLine)

  // Assert: every one is a refusal with its own sentence, and nothing was built or written.
  const refusals = Object.fromEntries(
    Object.entries(results).map(([name, result]) => [
      name,
      [result.code, lineOf(result.stderr, 'Health refused:')],
    ]),
  )
  assert.deepEqual(refusals, {
    zeroShard: [
      2,
      'Health refused: --shard takes i/N with 1 <= i <= N <= 1000, not "0/3".',
    ],
    pastTotal: [
      2,
      'Health refused: --shard takes i/N with 1 <= i <= N <= 1000, not "4/3".',
    ],
    notAFraction: [
      2,
      'Health refused: --shard takes i/N with 1 <= i <= N <= 1000, not "two".',
    ],
    noFolder: [2, 'Health refused: --shard needs --out <folder>.'],
    shardWithMerge: [
      2,
      'Health refused: --shard and --merge are different modes.',
    ],
    shardWithFormat: [2, 'Health refused: --shard takes only --out.'],
    outAlone: [2, 'Health refused: --out belongs to --shard.'],
    missingMergeFolder: [
      2,
      'Health refused: --merge needs a folder of shard results; no-such-folder is none.',
    ],
    compareAlone: [2, 'Health refused: --compare belongs to --merge.'],
  })
  await assert.rejects(stat(join(fixture.root, 'dist')), { code: 'ENOENT' })
  await assert.rejects(stat(join(fixture.root, 'out')), { code: 'ENOENT' })
})

// Value: protects=the equivalence of the sharded and the single measured run on a small checkout: the merged coverage map is byte for byte the single run's, so the CI merge may replace the single job; fails_when=a shard drops or renames a dump wrongly, the merge pools another set of dumps, or c8 reads the shards' dumps differently from its own run (the two SHA-256 values differ, exit 2); why_new=Cycle 0094 task 11 (eng review R4, R7); seam=the fixture checkout: one single run with --keep-coverage, one shard run with --shard 1/1, one merge with --compare; no_claim=that the real suite's merged map equals its single run (the equivalence run in CI shows that); the fixture's timings file, dumps and tests stand in for the real ones
test('a merged shard run reports the same coverage map as the single run', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/test-timings.json': JSON.stringify({
      files: { 'amount.test.js': { totalMs: 5 } },
    }),
  })
  const single = join(fixture.temporary, 'single-coverage.json')
  const shards = join(fixture.temporary, 'shards')

  // Act
  const singleRun = await runChecker(fixture, ['--keep-coverage', single])
  const shardRun = await runChecker(fixture, [
    '--shard',
    '1/1',
    '--out',
    join(shards, 'health-shard-1'),
  ])
  const mergeRun = await runChecker(fixture, [
    '--merge',
    shards,
    '--compare',
    single,
  ])

  // Assert: the merge printed one SHA-256 for both maps and scored health as the single run did.
  assert.equal(singleRun.code, 0, singleRun.stderr)
  assert.equal(shardRun.code, 0, shardRun.stderr)
  assert.match(
    lineOf(shardRun.stderr, 'Shard 1 of 1:'),
    /^Shard 1 of 1: 2 tests in 1 files; 1 coverage dumps in /,
  )
  assert.equal(mergeRun.code, 0, mergeRun.stderr)
  const hashes =
    /^Coverage map SHA-256: merged (\w{64}), single run (\w{64})\.$/m.exec(
      mergeRun.stderr,
    )
  assert.ok(hashes, mergeRun.stderr)
  assert.equal(hashes[1], hashes[2])
  assert.equal(
    lineOf(mergeRun.stderr, 'Merged 1 shards:'),
    'Merged 1 shards: 2 tests in 1 files; 1 passed, 1 skipped, 0 todo. Coverage of 1 source files.',
  )
})

// Value: protects=the equivalence run's verdict: a merged map that differs from the single run's must fail the CI job, not pass with a printed hash nobody reads; fails_when=`--compare` against a different coverage file exits 0; why_new=Cycle 0094 task 11 (eng review R7); seam=the fixture checkout: one shard run, one merge against a map that is not its own; no_claim=none
test('a merge compared with a different coverage map refuses after printing both hashes', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/test-timings.json': JSON.stringify({ files: {} }),
  })
  const shards = join(fixture.temporary, 'shards')
  const other = join(fixture.temporary, 'other-coverage.json')
  await writeFile(other, '{}')
  const shardRun = await runChecker(fixture, [
    '--shard',
    '1/1',
    '--out',
    join(shards, 'health-shard-1'),
  ])

  // Act
  const mergeRun = await runChecker(fixture, [
    '--merge',
    shards,
    '--compare',
    other,
    '--format',
    'json',
  ])

  // Assert
  assert.equal(shardRun.code, 0, shardRun.stderr)
  assert.equal(mergeRun.code, 2)
  assert.match(
    lineOf(mergeRun.stderr, 'Coverage map SHA-256:'),
    /^Coverage map SHA-256: merged \w{64}, single run \w{64}\.$/,
  )
  assert.match(
    lineOf(mergeRun.stderr, 'Health refused:'),
    /^Health refused: The merged coverage map differs from the single run's coverage map: .*amount\.ts: only in the merged map\.$/,
  ) // Fallow's report was shown before the refusal, so the findings stay readable above it.
  assert.equal(JSON.parse(mergeRun.stdout).kind, 'health')
})

/**
 * Runs the single run and one shard of the fixture, then merges with `--compare` against a copy of the single run's coverage map that `changeMap` rewrites.
 * @param context - The test context.
 * @param changeMap - Receives the parsed single-run map and mutates it.
 * @returns The merge run's `{ code, stdout, stderr }`.
 * @example
 * await mergeAgainstChangedMap(context, (map) => {}) // => { code: 0, … }
 */
async function mergeAgainstChangedMap(context, changeMap) {
  const fixture = await createFixture(context, {
    'extension/test-timings.json': JSON.stringify({ files: {} }),
  })
  const single = join(fixture.temporary, 'single-coverage.json')
  const shards = join(fixture.temporary, 'shards')
  const singleRun = await runChecker(fixture, ['--keep-coverage', single])
  const shardRun = await runChecker(fixture, [
    '--shard',
    '1/1',
    '--out',
    join(shards, 'health-shard-1'),
  ])
  assert.equal(singleRun.code, 0, singleRun.stderr)
  assert.equal(shardRun.code, 0, shardRun.stderr)
  const map = JSON.parse(await readFile(single, 'utf8'))
  changeMap(map)
  await writeFile(single, JSON.stringify(map))
  return runChecker(fixture, ['--merge', shards, '--compare', single])
}

// Value: protects=the equivalence run against independent runs: a polling loop executes a different number of times in each run, so the raw maps differ in counts though the same code is covered; fails_when=--compare refuses maps that differ only in execution counts; why_new=Cycle 0094 part 2 /ship outside voice (Issue 241 task 11 fallback criterion); seam=the fixture checkout: merge compared with the single map whose counts were multiplied; no_claim=that the real suite's counts differ (CI shows that)
test('a merge compared with a map that differs only in execution counts passes as normalized-equal', async (context) => {
  // Arrange: every statement, function and branch count of the single run's map is multiplied by 7 and raised by 3, except counters that are 0.
  const scaled = (count) => (count > 0 ? count * 7 + 3 : 0)
  const changeCounts = (map) => {
    for (const file of Object.values(map)) {
      for (const key of Object.keys(file.s)) file.s[key] = scaled(file.s[key])
      for (const key of Object.keys(file.f)) file.f[key] = scaled(file.f[key])
      for (const key of Object.keys(file.b))
        file.b[key] = file.b[key].map(scaled)
    }
  }

  // Act
  const mergeRun = await mergeAgainstChangedMap(context, changeCounts)

  // Assert
  assert.equal(mergeRun.code, 0, mergeRun.stderr)
  assert.equal(
    lineOf(mergeRun.stderr, 'Coverage maps equal:'),
    'Coverage maps equal: normalized-equal.',
  )
})

// Value: protects=the equivalence run against a real coverage gap: a statement that one run covered and the other did not is a different measurement; fails_when=--compare passes maps where one counter is covered in one and not in the other; why_new=Cycle 0094 part 2 /ship outside voice (Issue 241 task 11 fallback criterion); seam=the fixture checkout: merge compared with the single map whose first statement counter was set to 0; no_claim=none
test('a merge compared with a map where one statement is no longer covered refuses and names the file and counter', async (context) => {
  // Arrange
  const uncoverFirstStatement = (map) => {
    map[Object.keys(map)[0]].s['0'] = 0
  }

  // Act
  const mergeRun = await mergeAgainstChangedMap(context, uncoverFirstStatement)

  // Assert
  assert.equal(mergeRun.code, 2)
  assert.match(
    lineOf(mergeRun.stderr, 'Health refused:'),
    /^Health refused: The merged coverage map differs from the single run's coverage map: .*amount\.ts: s\[0\] is true in the merged map, false in the single run \(covered or not\)\.$/,
  )
})

// Value: protects=the CI single run: it passes --keep-coverage a path under a folder that does not exist yet (RUNNER_TEMP/health-single), and a missing folder must not turn every pull request red; fails_when=the copy does not create the destination's folder (ENOENT, exit 2); why_new=Cycle 0094 part 2 review round (Major finding on fallow.yml's keep-coverage path); seam=the fixture checkout: one single run with a destination below two missing folders; no_claim=that the artifact upload finds the file (CI shows that)
test('a single run keeps its coverage map in a folder that does not exist yet', async (context) => {
  // Arrange
  const fixture = await createFixture(context)
  const kept = join(
    fixture.temporary,
    'missing',
    'health-single',
    'coverage-final.json',
  )

  // Act
  const result = await runChecker(fixture, ['--keep-coverage', kept])

  // Assert
  assert.equal(result.code, 0, result.stderr)
  assert.ok((await stat(kept)).size > 0)
})

// Value: protects=the shard folder against leftovers of another run: a dump or manifest from an earlier shard in the same folder would be pooled by the merge; fails_when=a shard writes into a folder that already holds a file; why_new=Cycle 0094 task 11 (/ship coverage audit); seam=the fixture checkout: one shard run into a folder that holds a file; no_claim=none
test('a shard run refuses an output folder that is not empty', async (context) => {
  // Arrange
  const fixture = await createFixture(context)
  const out = join(fixture.temporary, 'shard-out')
  await mkdir(out)
  await writeFile(join(out, 'left-over.json'), '{}')

  // Act
  const result = await runChecker(fixture, ['--shard', '1/1', '--out', out])

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    `Health refused: ${out} is not empty; a shard writes into a new folder.`,
  )
})

// Value: protects=the shard plan against a CI matrix larger than the suite: a shard with no file would upload an empty result the merge could mistake for a measurement; fails_when=a shard that receives no test file runs and exits 0; why_new=Cycle 0094 task 11 (/ship coverage audit); seam=the fixture checkout with one test file: shard 5 of 5; no_claim=none
test('a shard that receives no test file refuses to run', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/test-timings.json': JSON.stringify({ files: {} }),
  })
  const out = join(fixture.temporary, 'shard-out')

  // Act
  const result = await runChecker(fixture, ['--shard', '5/5', '--out', out])

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: Shard 5 of 5 has no test file; 1 files cannot fill 5 shards.',
  )
})

// Value: protects=the shard result against a failed run: a shard whose test fails measured less than its share and must leave no manifest the merge could accept; fails_when=a shard with a failing test exits 0 or writes manifest.json; why_new=Cycle 0094 task 11 (/ship coverage audit); seam=the fixture checkout: one shard run with a failing test; no_claim=none
test('a shard whose test fails exits with a refusal and writes no manifest', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/test-timings.json': JSON.stringify({ files: {} }),
    'extension/src/tests/amount.test.ts': `import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeAmount } from '../amount.js'

test('describes a positive amount', () => {
  assert.equal(describeAmount(3), 'negative')
})
`,
  })
  const out = join(fixture.temporary, 'shard-out')

  // Act
  const result = await runChecker(fixture, ['--shard', '1/1', '--out', out])

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: The suite failed (exit 1); a failed run measures no health.',
  )
  assert.equal(
    await stat(join(out, 'manifest.json')).catch((error) => error.code),
    'ENOENT',
  )
})

// Value: protects=the shard result against a source edited while its tests ran: the dumps would mix two sources; fails_when=a shard whose test edits a source file still writes its manifest and exits 0; why_new=Cycle 0094 task 11 (/ship coverage audit; the single run has the same test); seam=the fixture checkout: one shard run whose test appends to a source; no_claim=none
test('a source edited while a shard runs refuses the mixed evidence and writes no manifest', async (context) => {
  // Arrange
  const fixture = await createFixture(context, {
    'extension/test-timings.json': JSON.stringify({ files: {} }),
    'extension/src/tests/amount.test.ts': `import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { describeAmount } from '../amount.js'

test('describes a positive amount while its source changes', () => {
  appendFileSync(join(__dirname, '../../src/amount.ts'), '// edited\\n')
  assert.equal(describeAmount(3), 'positive')
})
`,
  })
  const out = join(fixture.temporary, 'shard-out')

  // Act
  const result = await runChecker(fixture, ['--shard', '1/1', '--out', out])

  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    lineOf(result.stderr, 'Health refused:'),
    'Health refused: The inputs changed while the suite ran, so its coverage would mix two sources: extension/src/amount.ts.',
  )
  assert.equal(
    await stat(join(out, 'manifest.json')).catch((error) => error.code),
    'ENOENT',
  )
})
