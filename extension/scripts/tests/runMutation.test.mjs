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

/** A report of Fallow with the members the description reads. @example reportOf({ killed: 60, survived: 40 }).summary.score // => 0.6 */
function reportOf({ killed, survived, reasons = [], mutants = [] }) {
  return {
    summary: {
      score: killed / (killed + survived),
      counts: { killed, timeout: 0, survived, pending: 5, no_coverage: 7 },
    },
    completion: { reasons },
    mutants,
  }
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
  // Arrange
  const options = {
    minScore: 60,
    fewestMutants: 50,
    testFiles: 4,
    sources: new Map(),
  }

  // Act
  const low = describeMutationRun(
    reportOf({ killed: 50, survived: 50, reasons: ['mutant-limit'] }),
    options,
  )
  const high = describeMutationRun(
    reportOf({ killed: 60, survived: 40 }),
    options,
  )
  const ended = describeMutationRun(
    reportOf({ killed: 50, survived: 50, reasons: ['time-budget'] }),
    options,
  )
  const few = describeMutationRun(
    reportOf({ killed: 10, survived: 39 }),
    options,
  )

  // Assert
  assert.equal(low.passed, false)
  assert.match(low.summary, /Score 50\.0%.*below the limit of 60%\./)
  assert.equal(high.passed, true)
  assert.equal(ended.passed, true)
  assert.match(ended.summary, /The time ran out before every chosen change ran/)
  assert.equal(few.passed, true)
  assert.match(few.summary, /Only 49 changes ran, fewer than the 50/)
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
    minScore: 60,
    fewestMutants: 50,
    testFiles: 4,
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
