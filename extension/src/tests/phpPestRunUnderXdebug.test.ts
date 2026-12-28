import assert from 'node:assert/strict'
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { phpTestConfigSchema } from '../phpTestConfigSchemas'
import type {
  PhpTestRunQuestion,
  PhpTestTargetFacts,
} from '../phpTestRuntimeTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { fakeLldbEditor } from './utils/fakeLldbDap'
import { folderWith } from './utils/folderWith'
import {
  SMALL_PEST,
  SMALL_PEST_ONE,
  TILL_PROJECT,
  TILL_PROJECT_ONE,
  TILL_TEST_LINES,
} from './utils/pestTillProject'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import { realPhpTestRun } from './utils/phpShopProject'
import { phpTestDeclaration } from './utils/phpTestFixture'

/** The Pests a test runs the till with: one written for it, and a real one where the machine names a `vendor` folder that Composer filled with it. Pest finds its project from where it lies, so that folder is copied. */
const PESTS = [
  { label: 'a Pest written for this test', vendor: undefined, skip: false },
  {
    label: 'the Pest of CODEBOOK_PEST_VENDOR',
    vendor: process.env.CODEBOOK_PEST_VENDOR,
    skip: process.env.CODEBOOK_PEST_VENDOR
      ? false
      : 'CODEBOOK_PEST_VENDOR names no vendor folder with a Pest',
  },
]

/** A run of one test of the till with every part real but the editor; the learner agrees. */
async function runOf(
  context: TestContext,
  php: string,
  declared: {
    testName: string
    vendor?: string
    /** The project with a stand-in for its Pest; that of Pest 4 unless a test names another. */
    project?: Readonly<Record<string, string>>
    pest?: Readonly<Record<string, string>>
    /** What a file of the learner's PHP settings holds. */
    settings?: string
    stops: Array<{ path: string; line: number; value: string }>
  },
) {
  const { vendor, testName, pest = SMALL_PEST, settings = '' } = declared
  const files: Record<string, string> = {
    ...(declared.project ?? TILL_PROJECT),
    ...(vendor ? {} : pest),
  }
  const project = await folderWith({ ...files, 'php.d/own.ini': settings })
  context.after(() => project.dispose())
  if (vendor)
    cpSync(vendor, join(project.folder, 'vendor'), {
      recursive: true,
      verbatimSymlinks: true,
    })
  const [first, ...more] = declared.stops.map(({ path, line, value }) => ({
    source: { path, hash: sha256(files[path] ?? ''), line, column: 1 },
    inspections: [{ path: value, mode: 'value', required: true }],
  }))
  const questions: PhpTestRunQuestion[] = []
  const targets: PhpTestTargetFacts[] = []
  const run = await realPhpTestRun(
    {
      runId: 'pest-run-1',
      configuration: phpTestConfigSchema.parse(
        phpTestDeclaration({
          adapter: 'pest',
          testFile: 'tests/TillTest.php',
          testName,
          ...first,
          additionalStops: more.map(({ source, inspections }) => ({
            ...source,
            anchorIndex: 0,
            inspections,
          })),
        }),
      ),
      citedSources: ['src/Till.php', 'tests/TillTest.php'].map((path) => {
        const text = files[path] ?? ''
        const lineCount = text.split('\n').length
        return { path, text, hash: sha256(text), lineCount }
      }),
      onConfirmed: async () => ({
        output: () => undefined,
        target: (_elapsedMs, facts) => targets.push(facts),
        stop: () => undefined,
        end: () => undefined,
      }),
    },
    {
      workspace: project.folder,
      php,
      fake: await fakeLldbEditor(),
      settingsFolder: project.at('php.d'),
      onQuestion: (question) => questions.push(question),
    },
  )
  context.after(() => run.stop())
  return { run, questions, targets }
}

for (const { label, vendor, skip } of PESTS) {
  // Value: protects=a learner's question about code that a Pest test reaches: the test is found by the title in the file, pauses in the code it tests and in its own closure, in the first row of its dataset, and ends with its own report; fails_when=the name Pest gives a test, its method, its rows or the filter are taken for something else, so that no stop pauses or another test runs; no_claim=a real editor, and each release of Pest, which CODEBOOK_PEST_VENDOR brings
  test(
    `with ${label}, a test named by its title pauses in the code it tests and in its closure, and names the row`,
    { skip },
    async (context) => {
      // Arrange
      const here = await phpWithXdebug()
      if ('skip' in here) {
        context.skip(here.skip)
        return
      }
      const { run, questions, targets } = await runOf(
        context,
        here.installation.php,
        {
          vendor,
          testName: 'takes some_money off',
          stops: [
            { path: 'src/Till.php', line: 8, value: '$sum' },
            {
              path: 'tests/TillTest.php',
              line: TILL_TEST_LINES.afterCall,
              value: '$total',
            },
          ],
        },
      )

      // Act
      await run.prepare()
      const seen = []
      for (const stop of ['the first stop', 'the second stop']) {
        await waitUntil(
          () => run.view().state === 'paused',
          `${stop} (${JSON.stringify(run.view())})`,
          20_000,
        )
        const { captures, pause } = run.view()
        const { frame, dataSet, facts } = captures.at(-1)!
        seen.push([frame.name, dataSet, facts[0]?.display])
        await run.continue(pause!)
      }
      await waitUntil(() => run.view().state === 'ended', 'the end', 20_000)

      // Assert
      assert.equal(
        questions[0]?.testName,
        "`a till's discount` → it takes some_money off",
      )
      assert.equal(questions[0]?.testClass, undefined)
      assert.deepEqual(seen, [
        ['Shop\\total', 'dataset "three off"', '12'],
        [
          `P\\Tests\\TillTest->{closure:${TILL_TEST_LINES.closure}}`,
          'dataset "three off"',
          '9',
        ],
      ])
      assert.deepEqual(run.view().result, { exitCode: 0, expectedExitCode: 0 })
      assert.deepEqual(run.view().stopsPassed, [])
      assert.equal(targets[0]?.runner, 'pest')
      assert.equal(targets[0]?.testClass, undefined)
      assert.match(targets[0]?.pestVersion ?? '', /^\d+\.\d+/)
    },
  )
}

for (const { label, vendor, skip } of [
  { label: 'a Pest 1 written for this test', vendor: undefined, skip: false },
  {
    label: 'the Pest 1 of CODEBOOK_PEST_ONE_VENDOR',
    vendor: process.env.CODEBOOK_PEST_ONE_VENDOR,
    skip: process.env.CODEBOOK_PEST_ONE_VENDOR
      ? false
      : 'CODEBOOK_PEST_ONE_VENDOR names no vendor folder with a Pest 1',
  },
])
  // Value: protects=a project that still tests with Pest 1 is explained as one with a later Pest: one test by its title, its stops with values, its row, its result, also on a PHP from 8.4 on whose settings leave deprecations out; fails_when=no stop counts because Pest 1 runs every test in one method, or the row is taken for a part of the title; no_claim=a real editor
  test(
    `with ${label}, a test named by its title pauses in the code it tests and in its closure, and names the row`,
    { skip },
    async (context) => {
      // Arrange
      const here = await phpWithXdebug()
      if ('skip' in here) {
        context.skip(here.skip)
        return
      }
      const { run, targets } = await runOf(context, here.installation.php, {
        vendor,
        project: TILL_PROJECT_ONE,
        pest: SMALL_PEST_ONE,
        settings: 'error_reporting = E_ALL & ~E_DEPRECATED\n',
        testName: 'takes money off',
        stops: [
          { path: 'src/Till.php', line: 8, value: '$sum' },
          { path: 'tests/TillTest.php', line: 9, value: '$total' },
        ],
      })

      // Act
      await run.prepare()
      const seen = []
      for (const stop of ['the first stop', 'the second stop']) {
        await waitUntil(
          () => run.view().state === 'paused',
          `${stop} (${JSON.stringify(run.view())})`,
          20_000,
        )
        const { captures, pause } = run.view()
        const { frame, dataSet, facts } = captures.at(-1)!
        seen.push([frame.name, dataSet, facts[0]?.display])
        await run.continue(pause!)
      }
      await waitUntil(() => run.view().state === 'ended', 'the end', 20_000)

      // Assert
      assert.deepEqual(seen, [
        ['Shop\\total', 'data set "three off"', '12'],
        ['P\\Tests\\TillTest->{closure:7}', 'data set "three off"', '9'],
      ])
      const { result, stopsPassed } = run.view()
      const output = run.view().outputTail.join('\n')
      assert.deepEqual(result, { exitCode: 0, expectedExitCode: 0 })
      assert.deepEqual(stopsPassed, [])
      assert.match(output, /it takes money off with \(0\)/)
      assert.doesNotMatch(output, /with care/)
      assert.match(targets[0]?.pestVersion ?? '', /^1\./)
    },
  )

// Value: protects=a test that Pest writes on one line, whose line also runs when the file is loaded; fails_when=the pause at the load is shown as the test's, or the one inside the closure is lost; no_claim=none
test('a test on a single line pauses inside its closure, and the load of the file counts as passed', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const { run } = await runOf(context, here.installation.php, {
    testName: 'is one line',
    stops: [{ path: 'tests/TillTest.php', line: 20, value: '$this' }],
  })

  // Act
  await run.prepare()
  await waitUntil(() => run.view().state === 'paused', 'the stop', 20_000)

  // Assert
  assert.equal(
    run.view().captures[0]?.frame.name,
    'P\\Tests\\TillTest->{closure:20}',
  )
  assert.deepEqual(run.view().stopsPassed, [{ stopIndex: 0, count: 1 }])
})

// Value: protects=the learner is asked about a test that is there; fails_when=a name the file does not have starts a run that ends with "No tests found"; no_claim=every way to name a test (findPestTest.test.ts)
test('a title the file does not have is refused with its titles, and nobody is asked', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const { run, questions } = await runOf(context, here.installation.php, {
    testName: 'takes no money',
    stops: [{ path: 'src/Till.php', line: 8, value: '$sum' }],
  })

  // Act
  const refused = await run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(
    refused.message,
    '"tests/TillTest.php" declares no Pest test "takes no money". Its tests are "it is empty", "`a till\'s discount` → it takes some_money off", "it is one line". Nothing of the project was run.',
  )
  assert.deepEqual(questions, [])
})
