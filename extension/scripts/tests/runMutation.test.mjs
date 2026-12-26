import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { chooseMutationTests } from '../utils/chooseMutationTests.mjs'
import { describeMutationRun } from '../utils/describeMutationRun.mjs'
import { readImports } from '../utils/readImports.mjs'

const run = promisify(execFile)
const LIMITS = {
  testsPerFile: 2,
  slowestMs: 2000,
  totalMs: 5000,
  unrecordedMs: 1000,
}

/** Makes a folder with the given files that is removed after the test. @example await folderWith(context, { 'src/a.ts': 'export const a = 1\n' }) // => '/private/tmp/codebook-mutation-1a2b3c' */
async function folderWith(context, files) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-mutation-')),
  )
  context.after(() => rm(folder, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(folder, path, '..'), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  return folder
}

/** A report of Fallow with the members the description reads, of one changed file `src/a.ts`. @example reportOf({ killed: 60, survived: 40 }).summary.counts.killed // => 60 */
function reportOf({
  killed = 0,
  survived = 0,
  timeout = 0,
  reasons = [],
  mutants = [],
  baselineFailures = [],
  unloadedPaths = [],
  changedPaths = [],
}) {
  return {
    summary: {
      counts: { killed, timeout, survived, pending: 5, no_coverage: 7 },
    },
    completion: { reasons },
    mutants,
    baseline_failures: baselineFailures,
    unloaded_paths: unloadedPaths,
    files: [{ path: 'src/a.ts' }],
    worktree: { checked: true, allow_dirty: true, changed_paths: changedPaths },
  }
}

/** The options of a run of four test files in which Fallow did not break. */
const RUN = {
  minScore: 60,
  fewestMutants: 50,
  testFiles: 4,
  hasFallowFailed: false,
  sources: new Map(),
}

// Value: protects=which tests decide whether a change is noticed: the ones that import the changed file most directly; fails_when=a file that a thousand tests reach gets far tests before its own, or a limit is passed so the job runs over its ten minutes; why_new=the mutation job; seam=a made-up graph of imports; no_claim=that near tests notice more than far ones
test('a changed file is tried on its nearest tests first, as many as one file may have', () => {
  // Arrange
  const imports = new Map([
    ['src/tests/far.test.ts', ['src/service.ts']],
    ['src/tests/near.test.ts', ['src/size.ts']],
    ['src/tests/middle.test.ts', ['src/list.ts']],
    ['src/tests/other.test.ts', ['src/unrelated.ts']],
    ['src/service.ts', ['src/list.ts']],
    ['src/list.ts', ['src/size.ts']],
  ])

  // Act
  const { chosen } = chooseMutationTests({
    changedFiles: ['src/size.ts'],
    tests: [
      'src/tests/far.test.ts',
      'src/tests/middle.test.ts',
      'src/tests/near.test.ts',
      'src/tests/other.test.ts',
    ],
    imports,
    changedTests: new Set(),
    recordedMs: () => 100,
    limits: LIMITS,
  })

  // Assert
  assert.deepEqual(chosen, [
    'src/tests/near.test.ts',
    'src/tests/middle.test.ts',
  ])
})

test('a test the pull request changes is chosen before an unchanged one that is one import nearer', () => {
  // Arrange
  const imports = new Map([
    ['src/tests/changed.test.ts', ['src/list.ts']],
    ['src/tests/near.test.ts', ['src/size.ts']],
    ['src/list.ts', ['src/size.ts']],
  ])

  // Act
  const { chosen } = chooseMutationTests({
    changedFiles: ['src/size.ts'],
    tests: ['src/tests/changed.test.ts', 'src/tests/near.test.ts'],
    imports,
    changedTests: new Set(['src/tests/changed.test.ts']),
    recordedMs: () => 100,
    limits: { ...LIMITS, testsPerFile: 1 },
  })

  // Assert
  assert.deepEqual(chosen, ['src/tests/changed.test.ts'])
})

test('a full time limit still leaves each changed file its nearest test', () => {
  // Arrange
  const imports = new Map([
    ['src/tests/a1.test.ts', ['src/a.ts']],
    ['src/tests/a2.test.ts', ['src/a.ts']],
    ['src/tests/b1.test.ts', ['src/b.ts']],
  ])

  // Act
  const { chosen } = chooseMutationTests({
    changedFiles: ['src/a.ts', 'src/b.ts'],
    tests: [
      'src/tests/a1.test.ts',
      'src/tests/a2.test.ts',
      'src/tests/b1.test.ts',
    ],
    imports,
    changedTests: new Set(),
    recordedMs: () => 1000,
    limits: { ...LIMITS, totalMs: 2000 },
  })

  // Assert
  assert.deepEqual(chosen, ['src/tests/a1.test.ts', 'src/tests/b1.test.ts'])
})

// Value: protects=the runner from a change that runs inside a browser, a debugger or a package build, and the other test processes from a `dist` that is being replaced; fails_when=a test that reaches such a helper, builds the extension or is too slow is chosen; why_new=the mutation job; seam=a made-up graph of imports; no_claim=that the list of helpers names every one that starts a program
test('a test that starts Chrome, builds the extension or takes too long is left out with its reason', () => {
  // Arrange
  const imports = new Map([
    [
      'src/tests/page.test.ts',
      ['src/a.ts', 'src/tests/utils/realHeadlessPage.ts'],
    ],
    ['src/tests/slow.test.ts', ['src/a.ts']],
    ['scripts/tests/package.test.mjs', ['src/a.ts']],
  ])

  // Act
  const { chosen, leftOut } = chooseMutationTests({
    changedFiles: ['src/a.ts'],
    tests: [
      'scripts/tests/package.test.mjs',
      'src/tests/page.test.ts',
      'src/tests/slow.test.ts',
    ],
    imports,
    changedTests: new Set(),
    recordedMs: (path) => (path.includes('slow') ? 9000 : 100),
    limits: LIMITS,
  })

  // Assert
  assert.deepEqual(chosen, [])
  assert.deepEqual(
    [...leftOut],
    [
      ['scripts/tests/package.test.mjs', 'builds the extension'],
      ['src/tests/page.test.ts', 'starts Google Chrome'],
      ['src/tests/slow.test.ts', 'takes 9 s'],
    ],
  )
})

test('an import that only the type checker reads brings no test near a file, a compiled file named as text does', async (context) => {
  // Arrange
  const folder = await folderWith(context, {
    'src/a.ts': 'export const a = 1\n',
    'src/b.ts': 'export type B = 1\n',
    'src/c.ts': 'export const c = 1\n',
    'src/tests/all.test.ts': [
      "import type { B } from '../b'",
      "import { a } from '../a'",
      "type C = typeof import('../c')",
      "await loadModule(resolve(__dirname, '../reader.js'))",
      '',
    ].join('\n'),
    'src/reader.ts': 'export {}\n',
    'skills/codebook/render.mjs': 'export {}\n',
    'scripts/run.mjs': "import '../skills/codebook/render.mjs'\n",
  })

  // Act
  const imports = await readImports(folder)

  // Assert
  assert.deepEqual(imports.get('src/tests/all.test.ts'), [
    'src/a.ts',
    'src/reader.ts',
  ])
  assert.deepEqual(imports.get('scripts/run.mjs'), [
    'skills/codebook/render.mjs',
  ])
})

// Value: protects=the verdict of the mutation job: a low score of a whole run fails it, and a score that says little never does; fails_when=a run that the time ended or that tried a handful of changes fails a pull request, or a low score of a whole run passes; why_new=the mutation job; seam=a made-up report of Fallow; no_claim=that the limit itself is right (the measured runs in the workflow's comment show that)
test('only a whole run of enough changes is held against the limit of the score', () => {
  // Act
  const low = describeMutationRun(
    reportOf({ killed: 50, survived: 50, reasons: ['mutant-limit'] }),
    RUN,
  )
  const high = describeMutationRun(reportOf({ killed: 60, survived: 40 }), RUN)
  const ended = describeMutationRun(
    reportOf({ killed: 50, survived: 50, reasons: ['time-budget'] }),
    RUN,
  )
  const few = describeMutationRun(reportOf({ killed: 10, survived: 39 }), RUN)

  // Assert
  assert.equal(low.exitCode, 1)
  assert.match(low.summary, /Score 50\.0%.*below the limit of 60%\./)
  assert.equal(high.exitCode, 0)
  assert.equal(ended.exitCode, 0)
  assert.match(ended.summary, /The time ran out before every chosen change ran/)
  assert.equal(few.exitCode, 0)
  assert.match(few.summary, /Only 49 changes were decided, fewer than the 50/)
})

// Value: protects=the mutation job from staying green for good once its tests no longer work: a Fallow update that breaks the loader, a `dist` that is not there; fails_when=a run in which no change was decided passes, or does not say why nothing was measured; why_new=a run whose 16 tests all failed passed with "Only 0 changes ran" (review of 0.2.197); seam=made-up reports with what Fallow 4.0.1 writes in each case; no_claim=that Fallow goes on writing these members (a real run in a clone showed the first case)
test('a run that measured nothing is no pass and names its cause', () => {
  // Arrange
  const brokenTests = reportOf({
    reasons: ['baseline-failure', 'unloaded-files'],
    baselineFailures: [
      {
        file: 'src/tests/a.test.ts',
        message: "Error: Cannot find module 'a.test.js'\n    at Module.load",
      },
      { file: 'src/tests/b.test.ts', message: 'Error: second' },
    ],
    unloadedPaths: ['src/a.ts'],
  })

  // Act
  const results = {
    everyTestFails: describeMutationRun(brokenTests, {
      ...RUN,
      testFiles: 2,
      hasFallowFailed: true,
    }),
    noTestChosen: describeMutationRun(reportOf({}), { ...RUN, testFiles: 0 }),
    noTime: describeMutationRun(reportOf({ reasons: ['time-budget'] }), RUN),
    onlyTimeOuts: describeMutationRun(reportOf({ timeout: 3 }), RUN),
    notLoaded: describeMutationRun(
      reportOf({ unloadedPaths: ['src/a.ts'] }),
      RUN,
    ),
    unknown: describeMutationRun(reportOf({ reasons: ['interrupted'] }), {
      ...RUN,
      hasFallowFailed: true,
    }),
  }

  // Assert
  for (const [name, { exitCode, summary, annotations }] of Object.entries(
    results,
  )) {
    assert.equal(exitCode, 2, name)
    assert.match(
      summary,
      /Nothing was measured, so this run is no pass\./,
      name,
    )
    assert.match(annotations[0], /^::error title=Mutation::Nothing was/, name)
  }
  assert.match(
    results.everyTestFails.summary,
    /2 of the 2 chosen test files fail without any change: src\/tests\/a\.test\.ts, src\/tests\/b\.test\.ts\. The first error: Error: Cannot find module 'a\.test\.js'\n/,
  )
  assert.match(results.noTestChosen.summary, /No test file near the changed/)
  assert.match(results.noTime.summary, /before a change was tried/)
  assert.match(results.onlyTimeOuts.summary, /\(3\) ended at its time limit/)
  assert.match(results.notLoaded.summary, /no changed file \(src\/a\.ts\)/)
  assert.match(results.unknown.summary, /Fallow broke off \(interrupted\)/)
})

test('changes that no working test reaches are told and fail no pull request', () => {
  // Act
  const { exitCode, summary } = describeMutationRun(reportOf({}), RUN)

  // Assert
  assert.equal(exitCode, 0)
  assert.match(summary, /None of these tests reaches 7 others\./)
})

// Value: protects=a verdict that is the same on a fast and on a slow machine; fails_when=a change that ended at its time limit counts as noticed, so 53.8% reads 59.1% and passes a limit between the two; why_new=five of 44 changes ended so on a busy Mac (review of 0.2.197); seam=a made-up report; no_claim=which of them an endless loop ended
test('changes that ended at their time limit are named beside the score and never decide it', () => {
  // Act
  const withoutTimeOuts = describeMutationRun(
    reportOf({ killed: 58, survived: 42 }),
    RUN,
  )
  const withTimeOuts = describeMutationRun(
    reportOf({ killed: 58, survived: 42, timeout: 12 }),
    RUN,
  )

  // Assert
  assert.equal(withoutTimeOuts.exitCode, 1)
  assert.equal(withTimeOuts.exitCode, 1)
  assert.match(
    withTimeOuts.summary,
    /Score 58\.0%: tests noticed 58 of 100 .*\. 12 more ended at their time limit\./,
  )
})

// Value: protects=the developer who runs the mutants in their own checkout, and the reader of a score that fewer tests gave than were chosen; fails_when=a test that fails without any change, or a file that a tried change made a test write, is not named; why_new=both stood only in Fallow's own report (review of 0.2.197); seam=a made-up report; no_claim=that Fallow sees every written file (it reads Git's status, so an ignored file is not named)
test('tests that fail without any change and files that tests changed are named beside the score', () => {
  // Act
  const { exitCode, summary, annotations } = describeMutationRun(
    reportOf({
      killed: 70,
      survived: 30,
      baselineFailures: [
        { file: 'src/tests/a.test.ts', message: 'Error: first\n    at a' },
        { file: 'src/tests/a.test.ts', message: 'Error: second' },
      ],
      changedPaths: ['extension/left-behind.txt'],
    }),
    RUN,
  )

  // Assert
  assert.equal(exitCode, 0)
  assert.match(
    summary,
    /### Chosen test files that fail without any change \(1\)\n\n- `src\/tests\/a\.test\.ts`: Error: first\n/,
  )
  assert.match(
    summary,
    /### Tests changed these files \(1\)[^#]*\n- `extension\/left-behind\.txt`\n/,
  )
  assert.deepEqual(annotations, [
    '::warning title=Mutation::1 chosen test files fail without any change: src/tests/a.test.ts',
    '::warning title=Mutation::Tests changed files of the checkout: extension/left-behind.txt',
  ])
})

test('a change that no test notices is named with its line, its function and the code on both sides, best rank first', () => {
  // Arrange
  // The arrow before the condition takes three bytes, so a span read as characters would cut the code.
  const source = '// →\nif (a > b) return'
  const survivor = (rank, line, change) => ({
    mutant_id: `id${rank}`,
    file: 'src/a.ts',
    line,
    function: 'sizeOf',
    rank,
    status: 'survived',
    span: [11, 16],
    change,
  })
  const report = reportOf({
    killed: 60,
    survived: 2,
    mutants: [
      survivor(9, 30, { from: '<condition>', to: 'true' }),
      survivor(2, 12, { from: 'a || b', to: 'a && b' }),
      { ...survivor(1, 5, { from: '1', to: '2' }), status: 'killed' },
    ],
  })

  // Act
  const { summary, annotations } = describeMutationRun(report, {
    ...RUN,
    sources: new Map([['src/a.ts', Buffer.from(source)]]),
  })

  // Assert
  assert.deepEqual(annotations, [
    '::warning file=extension/src/a.ts,line=12,title=No test notices this change::`a || b` → `a && b` in sizeOf: every test that ran still passes.',
    '::warning file=extension/src/a.ts,line=30,title=No test notices this change::`a > b` → `true` in sizeOf: every test that ran still passes.',
  ])
  assert.match(
    summary,
    /\| `src\/a\.ts:12` \| `sizeOf` \| `a \\\|\\\| b` → `a && b` \| `id2` \|\n\| `src\/a\.ts:30`/,
  )
})

// Value: protects=that a change reaches the tests at all: the source a test names runs as its compiled file, and a source that Fallow changed runs compiled in place of its `dist` file, by `require` and by the text that `loadModule` reads; fails_when=a test runs the unchanged `dist` file, so every change would look unnoticed; why_new=the mutation job; seam=a small extension with a copy of the loader, and a hook that changes one source as Fallow's does; no_claim=that Fallow's own hook keeps working this way (the job's score shows that)
test('a source changed by Fallow runs in place of its compiled file, and an unchanged one runs as compiled', async (context) => {
  // Arrange: the compiled files say `compiled`, so a result tells where each value came from.
  const folder = await folderWith(context, {
    'package.json': '{}',
    'tsconfig.json':
      '{ "compilerOptions": { "module": "Node16", "target": "ES2023" } }',
    'src/changed.ts': "export const changed: string = 'source'\n",
    'src/same.ts': "export const same: string = 'source'\n",
    'src/tests/loaded.test.ts': 'this is no JavaScript',
    'dist/changed.js': "exports.changed = 'compiled'\n",
    'dist/same.js': "exports.same = 'compiled'\n",
    'dist/tests/loaded.test.js': `
      const promises = require('node:fs/promises')
      const { changed } = require('../changed')
      const { same } = require('../same')
      promises.readFile(require.resolve('../changed'), 'utf8').then((text) =>
        console.log(JSON.stringify({ changed, same, read: text.includes('by Fallow') })))
    `,
    'fallow.cjs': `
      const { registerHooks } = require('node:module')
      registerHooks({
        load(url, context, nextLoad) {
          const result = nextLoad(url, context)
          return url.endsWith('/src/changed.ts')
            ? { ...result, source: "export const changed: string = 'by Fallow'" }
            : result
        },
      })
    `,
  })
  await mkdir(join(folder, 'scripts/utils'), { recursive: true })
  const loader = join(folder, 'scripts/utils/mutationLoader.mjs')
  await copyFile(
    fileURLToPath(new URL('../utils/mutationLoader.mjs', import.meta.url)),
    loader,
  )
  await symlink(
    fileURLToPath(new URL('../../node_modules', import.meta.url)),
    join(folder, 'node_modules'),
    'junction',
  )

  // Act
  const { stdout } = await run(process.execPath, [
    '--require',
    join(folder, 'fallow.cjs'),
    '--import',
    pathToFileURL(loader).href,
    join(folder, 'src/tests/loaded.test.ts'),
  ])

  // Assert
  assert.deepEqual(JSON.parse(stdout), {
    changed: 'by Fallow',
    same: 'compiled',
    read: true,
  })
})
