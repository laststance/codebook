import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  copyFile,
  cp,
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
import { dropSlowTests } from '../utils/dropSlowTests.mjs'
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
  pending = 5,
  reasons = [],
  mutants = [],
  baselineFailures = [],
  unloadedPaths = [],
  changedPaths = [],
}) {
  return {
    summary: {
      counts: { killed, timeout, survived, pending, no_coverage: 7 },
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

// Value: protects=the runner from a server or a debugged process that runs changed code: the test that starts it through the product's own launch function is left out, whatever its name says, also when a helper of the tests starts it; fails_when=such a test is chosen for the launch function it calls, or a test that only reads product code which could start one is left out too; why_new=the list named helpers of the tests alone, and tests without one were chosen (viteServerLauncher, launchNodeServerBun); seam=a made-up graph of imports, and the extension's own; no_claim=a test that spells its own command line for a debugger
test('a test that starts a server or a debugged test run through the product is left out, by what it imports', async () => {
  // Arrange
  const imports = new Map([
    ['src/tests/starts.test.ts', ['src/utils/launchNodeServer.ts']],
    ['src/tests/helped.test.ts', ['src/tests/utils/startsVite.ts']],
    [
      'src/tests/utils/startsVite.ts',
      ['src/utils/launchViteDevelopmentServer.ts'],
    ],
    ['src/tests/debugs.test.ts', ['src/utils/launchNodeTest.ts']],
    ['src/tests/reads.test.ts', ['src/adapter.ts']],
    [
      'src/adapter.ts',
      [
        'src/utils/launchNodeServer.ts',
        'src/utils/launchViteDevelopmentServer.ts',
        'src/utils/launchNodeTest.ts',
      ],
    ],
  ])
  const choose = (graph, changedFiles) =>
    chooseMutationTests({
      changedFiles,
      tests: [...graph.keys()].filter((path) => path.endsWith('.test.ts')),
      imports: graph,
      changedTests: new Set(),
      recordedMs: () => 100,
      limits: LIMITS,
    })
  const launchers = [
    'src/utils/launchNodeServer.ts',
    'src/utils/launchViteDevelopmentServer.ts',
    'src/utils/launchNodeTest.ts',
  ]
  const extension = fileURLToPath(new URL('../../', import.meta.url))

  // Act
  const madeUp = choose(imports, launchers)
  const real = choose(await readImports(extension), launchers)

  // Assert
  assert.deepEqual(madeUp.chosen, ['src/tests/reads.test.ts'])
  assert.deepEqual(
    [...madeUp.leftOut],
    [
      ['src/tests/starts.test.ts', 'starts a server'],
      ['src/tests/helped.test.ts', 'starts a server'],
      ['src/tests/debugs.test.ts', 'debugs a test run'],
    ],
  )
  assert.equal(
    real.leftOut.get('src/tests/viteServerLauncher.test.ts'),
    'starts a server',
  )
  assert.equal(
    real.leftOut.get('src/tests/launchNodeServerBun.test.ts'),
    'starts a server',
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

// Value: protects=the mutation job from calling a run a pass that was cut off after its first changes: one noticed change of 250 is 100%; fails_when=a report with `interrupted`, or one of a Fallow that ended with an error, passes because some change was decided, or an end by the time budget, which Fallow counts as finished, fails; why_new=the cause was asked for only when nothing was decided; seam=made-up reports whose reasons and exit codes were measured with Fallow 4.0.1 (an interruption ends with 130 and may still write a report); no_claim=how Fallow handles the interruption
test('a run that broke off after some changes is no pass, and one that its time budget ended is', () => {
  // Arrange
  const cutOff = { killed: 1, pending: 249 }
  const reports = [
    [{ ...cutOff, reasons: ['mutant-limit', 'interrupted'] }, true],
    [{ ...cutOff, reasons: ['mutant-limit', 'interrupted'] }, false],
    [cutOff, true],
    [{ ...cutOff, reasons: ['mutant-limit', 'time-budget'] }, false],
  ]

  // Act
  const ends = reports.map(([report, hasFallowFailed]) =>
    describeMutationRun(reportOf(report), { ...RUN, hasFallowFailed }),
  )

  // Assert
  assert.deepEqual(
    ends.map(({ exitCode }) => exitCode),
    [2, 2, 2, 0],
  )
  assert.match(
    ends[0].summary,
    /The run broke off, so it is no pass\. Fallow ended early \(mutant-limit, interrupted\): 1 change was decided and 249 did not run\./,
  )
  assert.match(ends[2].summary, /Fallow ended early \(it gave no reason\)/)
  assert.doesNotMatch(ends[0].summary, /Nothing was measured|Score/)
  assert.match(
    ends[0].annotations[0],
    /^::error title=Mutation::The run broke off/,
  )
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

/** What a run of the script says and ends with, for a stand-in of Fallow that ends with `status` and writes `report` when there is one. */
async function runScriptWithFallow(context, { status, report }) {
  const folder = await folderWith(context, {
    'node_modules/fallow/bin/fallow': `
      const { writeFileSync } = require('node:fs')
      const report = ${JSON.stringify(report === undefined ? null : JSON.stringify(report))}
      const file = process.argv[process.argv.indexOf('--output-file') + 1]
      if (report !== null) writeFileSync(file, report)
      process.exit(${status})
    `,
  })
  await copyFile(
    fileURLToPath(new URL('../run-mutation.mjs', import.meta.url)),
    join(await makeFolder(folder, 'scripts'), 'run-mutation.mjs'),
  )
  await cp(
    fileURLToPath(new URL('../utils', import.meta.url)),
    join(folder, 'scripts/utils'),
    { recursive: true },
  )
  // On a runner the script would write into the summary of the job this test runs in.
  const { GITHUB_ACTIONS, GITHUB_STEP_SUMMARY, ...environment } = process.env
  const ended = await run(
    process.execPath,
    [join(folder, 'scripts/run-mutation.mjs'), '--min-score', '55'],
    { cwd: folder, env: environment },
  ).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
  )
  return { code: ended.code, text: ended.stdout + ended.stderr }
}

/** Makes a folder below another one and answers its path. @example await makeFolder('/tmp/a', 'scripts') // => '/tmp/a/scripts' */
async function makeFolder(folder, name) {
  await mkdir(join(folder, name), { recursive: true })
  return join(folder, name)
}

/** A plan of Fallow 4 with one mutant for each given disposition. @example planOf(['pruned']).counts.total // => 1 */
function planOf(dispositions) {
  return {
    kind: 'mutation-plan',
    counts: { total: dispositions.length },
    mutants: dispositions.map((disposition, index) => ({
      mutant_id: `id${index}`,
      file: 'src/a.ts',
      line: index + 1,
      disposition,
      ...(disposition === 'pruned' ? { prune_reason: 'side-effect-sink' } : {}),
    })),
  }
}

// Value: protects=the mutation job from staying green while it tries nothing: Fallow that cannot run, that dies before it writes, or whose plan this script no longer understands after an update; fails_when=one of them ends with exit 0, or with exit 1, which says that the score is too low; why_new=only the parts of the script were tested, never the script itself, and a plan without the word `planned` ended as "No line of the shipped code changed"; seam=a stand-in for Fallow in a temporary folder with a copy of the scripts; no_claim=what Fallow itself writes (its plans were read by hand from version 4.0.1)
test('the mutation script ends with 2 when Fallow fails, writes no report, or plans its changes in words the script does not know', async (context) => {
  // Arrange
  const runs = [
    [
      'an error',
      {
        status: 2,
        report: {
          error: true,
          message: 'base ref origin/main was not found',
          help: 'Fetch it first.',
        },
      },
      /Fallow could not run: base ref origin\/main was not found\. Fetch it first\./,
    ],
    ['no report', { status: 1 }, /Fallow could not run: it wrote no report\./],
    [
      'other words',
      { status: 0, report: planOf(['scheduled', 'scheduled', 'pruned']) },
      /Nothing was measured, so this run is no pass\. Fallow's plan holds 3 changes and calls none of them planned: scheduled \(2\), pruned \(1\)\./,
    ],
    [
      'counts without changes',
      { status: 0, report: { counts: { total: 12 }, mutants: [] } },
      /Nothing was measured, so this run is no pass\. Fallow's plan counts 12 changes and lists none\./,
    ],
    [
      'no list',
      { status: 0, report: { counts: { total: 0 } } },
      /Nothing was measured, so this run is no pass\. Fallow's plan has no list of changes\./,
    ],
    [
      'an interrupted plan',
      { status: 130, report: planOf([]) },
      /Nothing was measured, so this run is no pass\. Fallow broke off while it planned\./,
    ],
    [
      'a broken plan',
      { status: 2, report: planOf([]) },
      /Nothing was measured, so this run is no pass\. Fallow broke off while it planned\./,
    ],
  ]
  for (const [name, fallow, words] of runs) {
    // Act
    const { code, text } = await runScriptWithFallow(context, fallow)

    // Assert
    assert.equal(code, 2, `${name}: ${text}`)
    assert.match(text, words)
  }
})

// Value: protects=a pull request whose shipped lines hold nothing to try, such as a comment or a type, or only code that writes files, from failing for a test nobody can write; fails_when=an empty plan or a plan in which Fallow left every change out by its own rule ends with another code than 0, or says that no line changed although some did; why_new=the test above makes the script strict; seam=the same stand-in; no_claim=that Fallow leaves out the right functions
test('the mutation script passes when the changed lines hold nothing to try and says what Fallow left out', async (context) => {
  // Arrange
  const nothing = { status: 0, report: planOf([]) }
  const leftOut = { status: 0, report: planOf(['pruned', 'pruned']) }

  // Act
  const ends = [
    await runScriptWithFallow(context, nothing),
    await runScriptWithFallow(context, leftOut),
  ]

  // Assert
  assert.deepEqual(
    ends.map(({ code }) => code),
    [0, 0],
  )
  assert.match(
    ends[0].text,
    /No line of the shipped code changed in a way a test could be tried on\./,
  )
  assert.match(
    ends[1].text,
    /No test was tried: Fallow left out all 2 changes it could make to the changed lines \(side-effect-sink: 2\)\./,
  )
  assert.doesNotMatch(ends[1].text, /No line of the shipped code changed/)
})

// Value: protects=the limit of the whole script for a pull request with many new test files: their first runs share the time that is left beside the end of the run, and none starts without any; fails_when=each first run gets its full 2 s although less is left, or tests go on being tried after the time is spent, so the job is cut off before Fallow starts; why_new=the first runs never looked at the clock; seam=a clock that each first run moves by the time it may take; no_claim=how long a real test file takes to start
test('first runs of new tests stop when the time is spent, and each may take no more than what is left', async () => {
  // Arrange: 5 s are left for first runs, and every new test would run for ever.
  let leftMs = 5_000
  const limits = []

  // Act
  const { kept, slow, untried } = await dropSlowTests({
    tests: ['known', 'new1', 'new2', 'new3', 'new4', 'new5'],
    recordedMs: (test) => (test === 'known' ? 40 : undefined),
    processes: 1,
    limitMs: 2_000,
    msLeft: () => leftMs,
    runTrial: async (test, limitMs) => {
      limits.push([test, limitMs])
      leftMs -= limitMs
      return { timedOut: true }
    },
  })

  // Assert
  assert.deepEqual(limits, [
    ['new1', 2_000],
    ['new2', 2_000],
    ['new3', 1_000],
  ])
  assert.deepEqual(kept, ['known'])
  assert.deepEqual(slow, ['new1', 'new2'])
  assert.deepEqual(untried, ['new3', 'new4', 'new5'])
})

// Value: protects=a new test file that ends in time, which is most likely written for the change; fails_when=it is dropped for having no recorded time; why_new=the first runs moved to a function of their own; seam=first runs that end at once; no_claim=Fallow's own dry run
test('new tests that end in time are kept beside the known ones, in their order', async () => {
  // Arrange
  const tried = []

  // Act
  const { kept, slow, untried } = await dropSlowTests({
    tests: ['new1', 'known', 'new2'],
    recordedMs: (test) => (test === 'known' ? 40 : undefined),
    processes: 4,
    limitMs: 2_000,
    msLeft: () => 60_000,
    runTrial: async (test) => {
      tried.push(test)
      return { timedOut: false }
    },
  })

  // Assert
  assert.deepEqual(kept, ['new1', 'known', 'new2'])
  assert.deepEqual([slow, untried], [[], []])
  assert.deepEqual(tried, ['new1', 'new2'])
})
