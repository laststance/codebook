import assert from 'node:assert/strict'
import { existsSync, symlinkSync, writeFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import type { LldbRunCapture } from '../lldbRunTypes'
import type { PhpTestEnd, PhpTestRunQuestion } from '../phpTestRuntimeTypes'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { fakeLldbEditor } from './utils/fakeLldbDap'
import { folderWith } from './utils/folderWith'
import { declarationFor } from './utils/phpCartProject'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import {
  linkVendor,
  phpunitOfShop,
  realPhpTestRun,
  SHOP_CART,
  SHOP_PHPUNITS,
  SHOP_PROJECT,
  SHOP_SECRET,
} from './utils/phpShopProject'
import { runFolders } from './utils/phpTestRunHarness'

/** A run of the shop's one test with every part real but the editor, and what its history heard. */
async function runOf(
  context: TestContext,
  php: string,
  options: {
    vendor?: string
    line?: number
    files?: Record<string, string>
    /** A second stop, in a file of its own. */
    second?: { path: string; line: number }
  } = {},
) {
  const { vendor, line = 6, second } = options
  const files = {
    ...SHOP_PROJECT,
    ...phpunitOfShop(vendor),
    ...options.files,
  }
  const project = await folderWith(files)
  context.after(() => project.dispose())
  linkVendor(project.folder, vendor)
  const fake = await fakeLldbEditor()
  const questions: PhpTestRunQuestion[] = []
  const stops: Array<{
    capture: LldbRunCapture
    snapshot: ReplayDebugSnapshot | undefined
  }> = []
  const ends: PhpTestEnd[] = []
  const hash = sha256(SHOP_CART)
  const cited = [{ path: 'src/Cart.php', text: SHOP_CART, hash, lineCount: 8 }]
  const additionalStops = []
  if (second) {
    const text = files[second.path] ?? ''
    const source = { path: second.path, hash: sha256(text) }
    cited.push({ ...source, text, lineCount: text.split('\n').length })
    additionalStops.push({
      ...source,
      line: second.line,
      column: 1,
      anchorIndex: 0,
      inspections: [{ path: '$rate', mode: 'value', required: true }],
    })
  }
  const run = await realPhpTestRun(
    {
      runId: 'php-run-1',
      configuration: declarationFor(SHOP_CART, {
        source: { path: 'src/Cart.php', hash, line, column: 1 },
        inspections: [
          { path: '$sum', mode: 'value', required: true },
          { path: '$prices[0]', mode: 'value', required: true },
          { path: '$password', mode: 'value', required: true },
        ],
        ...(second ? { additionalStops } : {}),
      }),
      citedSources: cited,
      onConfirmed: async () => ({
        output: () => undefined,
        target: () => undefined,
        stop: (_elapsedMs, _generation, capture, snapshot) =>
          stops.push({ capture, snapshot }),
        end: (_elapsedMs, end) => ends.push(end),
      }),
    },
    {
      workspace: project.folder,
      php,
      fake,
      onQuestion: (question) => questions.push(question),
    },
  )
  context.after(() => run.stop())
  return { run, fake, project, questions, stops, ends }
}

for (const { label, vendor, skip } of SHOP_PHPUNITS)
  // Value: protects=a chat's one test pauses in the code under test with its values, in the first data set that reaches the line, no secret is shown anywhere, and the project's coverage report and log stay as they are; fails_when=PHPUnit runs no test because the project asks for coverage, a part of the run, the debugger or the reader does not fit the others, or a data set's name shows a password; no_claim=a real editor
  test(
    `with ${label}, a test pauses in the code it tests, with values and without secrets, and then ends`,
    { skip },
    async (context) => {
      // Arrange
      const here = await phpWithXdebug()
      if ('skip' in here) {
        context.skip(here.skip)
        return
      }
      const { run, fake, project, questions, stops, ends } = await runOf(
        context,
        here.installation.php,
        { vendor },
      )

      // Act
      await run.prepare()
      await waitUntil(
        () => run.view().state === 'paused',
        `the stop (${JSON.stringify(run.view().runFailure)})`,
        20_000,
      )
      const paused = run.view()
      await run.continue(paused.pause!)
      await waitUntil(() => run.view().state === 'ended', 'the end', 20_000)

      // Assert
      const [capture] = paused.captures
      assert.equal(questions[0]?.testClass, 'Shop\\Tests\\CartTest')
      assert.equal(capture?.frame.name, 'total')
      assert.equal(capture?.dataSet, '"key [masked]"')
      assert.deepEqual(
        capture?.facts.map(({ path, display }) => [path, display]),
        [
          ['$sum', '12'],
          ['$prices[0]', '4'],
          ['$password', '[masked]'],
        ],
      )
      const result = { exitCode: 0, expectedExitCode: 0 }
      assert.deepEqual(ends, [
        { kind: 'exited', result, stopsReached: [0], stopsNotReached: [] },
      ])
      assert.equal(stops[0]?.snapshot?.frames[0]?.name, 'total')
      assert.equal(
        JSON.stringify([fake.editorEvents, stops[0]?.capture]).includes(
          SHOP_SECRET,
        ),
        false,
      )
      assert.deepEqual(
        ['clover.xml', 'junit.xml'].filter((name) =>
          existsSync(project.at(name)),
        ),
        [],
      )
      await waitUntil(() => runFolders().length === 0, 'the folder to go')
    },
  )

// Value: protects=the replay's text is the text that ran: a file that the chat, git or a formatter writes while the learner reads the first pause gives no stop when PHP then loads it; fails_when=line 5 of the new text pauses and is saved under line 5 of the old one; no_claim=a file that PHP had loaded before it was written
test('a stop whose file is written during an earlier pause is not shown, and the run ends without it', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const tax =
    '<?php\nfunction tax(int $sum): int\n{\n    $rate = 10;\n    $tax = $sum * $rate;\n    return $tax;\n}\n'
  const { run, project, stops, ends, fake } = await runOf(
    context,
    here.installation.php,
    {
      files: {
        'src/Tax.php': tax,
        'tests/CartTest.php': SHOP_PROJECT['tests/CartTest.php']!.replace(
          'echo "opened',
          "require_once __DIR__.'/../src/Tax.php'; \\tax($sum); echo \"opened",
        ),
      },
      second: { path: 'src/Tax.php', line: 5 },
    },
  )
  await run.prepare()
  await waitUntil(() => run.view().state === 'paused', 'the stop', 20_000)

  // Act
  writeFileSync(
    project.at('src/Tax.php'),
    tax.replace('{\n', '{\n    // the rate of 2027\n'),
  )
  await run.continue(run.view().pause!)
  await waitUntil(() => run.view().state === 'ended', 'the end', 20_000)

  // Assert
  assert.equal(stops.length, 1)
  assert.deepEqual(ends, [
    {
      kind: 'exited',
      result: { exitCode: 0, expectedExitCode: 0 },
      stopsReached: [0],
      stopsNotReached: [1],
    },
  ])
  assert.match(
    JSON.stringify(fake.editorEvents),
    /Tax\.php changed after Codebook checked it, so line 5 can hold other code now\. This stop is not shown\./,
  )
})

// Value: protects=a learner whose php.ini preloads files for the command line sees the test pause; fails_when=the preloaded script takes the runner's place, the test runs past its stop and the chat reads that the line did not run; no_claim=a PHP without OPcache, which preloads nothing
test('a test pauses also with a PHP that preloads a file', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const { installation } = here
  const settings = await folderWith({ 'preload.php': '<?php\n' })
  context.after(() => settings.dispose())
  writeFileSync(
    settings.at('preload.ini'),
    `opcache.enable_cli=1\nopcache.preload=${settings.at('preload.php')}\n`,
  )
  const { PHP_INI_SCAN_DIR: before } = process.env
  process.env.PHP_INI_SCAN_DIR = `${installation.scanPath}:${settings.folder}`
  context.after(() => {
    if (before === undefined) delete process.env.PHP_INI_SCAN_DIR
    else process.env.PHP_INI_SCAN_DIR = before
  })
  const { run } = await runOf(context, installation.php)

  // Act
  await run.prepare()
  await waitUntil(
    () => ['paused', 'ended', 'failed'].includes(run.view().state),
    'the stop or the end',
    20_000,
  )

  // Assert
  assert.deepEqual([run.view().state, run.view().stopsReached], ['paused', [0]])
})

// Value: protects=PHP itself says which lines hold code before the learner is asked; fails_when=a stop on an empty line is let through and never pauses; no_claim=none
test('a stop on an empty line is refused with the lines beside it, and nobody is asked', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const { run, questions } = await runOf(context, here.installation.php, {
    line: 5,
  })

  // Act
  const refused = await run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(
    refused.message,
    'Stop 0 cannot pause: PHP cannot pause at the start of "src/Cart.php" line 5. The nearest lines where it can are 4 and 6. Nothing of the project was run.',
  )
  assert.deepEqual(questions, [])
})

// Value: protects=Stop at a pause ends PHP and leaves no process and no folder; fails_when=PHP runs on after a stopped run; no_claim=a program that ignores both signals
test('a run stopped at its pause leaves nothing behind', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const { run, ends } = await runOf(context, here.installation.php)
  await run.prepare()
  await waitUntil(() => run.view().state === 'paused', 'the stop', 20_000)

  // Act
  await run.stop()

  // Assert
  assert.equal(run.view().state, 'stopped')
  assert.equal(run.view().cleanupConfirmed, true)
  assert.deepEqual(ends, [
    {
      kind: 'stopped',
      stoppedBy: 'codebook',
      stopsReached: [0],
      stopsNotReached: [],
    },
  ])
  assert.deepEqual(runFolders(), [])
})

/** Waits for the run to stand or to end, whoever a pause belongs to. */
const standsOrEnds = async (
  run: Awaited<ReturnType<typeof runOf>>['run'],
  what: string,
): Promise<ReturnType<typeof run.view>> => {
  await waitUntil(
    () => ['paused', 'learner-paused', 'ended'].includes(run.view().state),
    what,
    20_000,
  )
  return run.view()
}

// Value: protects=with the real debugger, a chat gets its stop and its values although the learner has a breakpoint on that very line, and the learner's pauses at the next pass; fails_when=the first pause is the learner's, the second is run over, or their breakpoint goes; no_claim=the real editor
test('PHP stands for the chat first and for the learner next where both marked one line', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const { run, fake, project, ends } = await runOf(
    context,
    here.installation.php,
  )
  const cart = project.at('src/Cart.php')
  fake.keepOneBreakpointPerLine()
  fake.addLearnerBreakpoint(cart, 6)

  // Act
  await run.prepare()
  const first = await standsOrEnds(run, 'the stop')
  assert.ok(first.pause, `it reads ${first.state}`)
  await run.continue(first.pause)
  await waitUntil(() => run.view().state !== 'running', 'the next pass', 20_000)
  const next = run.view()
  fake.learnerRequest('continue', { threadId: 1 })
  await waitUntil(() => run.view().state === 'ended', 'the end', 20_000)

  // Assert
  assert.equal(first.state, 'paused')
  assert.equal(first.captures[0]?.facts[0]?.display, '12')
  assert.equal(next.state, 'learner-paused')
  assert.deepEqual(ends, [
    {
      kind: 'exited',
      result: { exitCode: 0, expectedExitCode: 0 },
      stopsReached: [0],
      stopsNotReached: [],
    },
  ])
  assert.deepEqual(fake.linesShownIn(cart), [6])
})

// Value: protects=the same where the learner's breakpoint stands under another name of the file, as a linked package has one, which PHP pauses at together with the stop; fails_when=the pause that names both is the learner's, or their breakpoint goes with Codebook's; no_claim=a file that PHP loads by its other name
test('a breakpoint of the learner’s under another name of the stop’s file leaves the stop to the chat', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const { run, fake, project } = await runOf(context, here.installation.php)
  symlinkSync('src', project.at('linked'))
  const otherName = project.at('linked/Cart.php')
  fake.keepOneBreakpointPerLine()
  fake.addLearnerBreakpoint(otherName, 6)

  // Act
  await run.prepare()
  const first = await standsOrEnds(run, 'the stop')
  assert.ok(first.pause, `it reads ${first.state}`)
  await run.continue(first.pause)
  await waitUntil(() => run.view().state !== 'running', 'the next pass', 20_000)

  // Assert
  assert.equal(first.captures[0]?.facts[0]?.display, '12')
  assert.equal(run.view().state, 'learner-paused')
  assert.deepEqual(fake.linesShownIn(otherName), [6])
  assert.deepEqual(fake.linesShownIn(project.at('src/Cart.php')), [])
})

// Value: protects=with the real debugger, a line that the learner clicks away and back during an earlier pause still gives the chat its stop; fails_when=PHP does not get the breakpoint again, or its pause is the learner's; no_claim=the real editor
test('a stop’s line that the learner marks again during an earlier pause still pauses for the chat', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const tax =
    '<?php\nfunction tax(int $sum): int\n{\n    $rate = 10;\n    $tax = $sum * $rate;\n    return $tax;\n}\n'
  const { run, project, fake } = await runOf(context, here.installation.php, {
    files: {
      'src/Tax.php': tax,
      'tests/CartTest.php': SHOP_PROJECT['tests/CartTest.php']!.replace(
        'echo "opened',
        "require_once __DIR__.'/../src/Tax.php'; \\tax($sum); echo \"opened",
      ),
    },
    second: { path: 'src/Tax.php', line: 5 },
  })
  fake.keepOneBreakpointPerLine()
  await run.prepare()
  const earlier = await standsOrEnds(run, 'the stop')

  // Act
  await fake.clickGutter(project.at('src/Tax.php'), 5)
  await fake.clickGutter(project.at('src/Tax.php'), 5)
  await run.continue(earlier.pause!)
  await waitUntil(
    () => run.view().state !== 'running',
    'the later stop',
    20_000,
  )
  const later = run.view()

  // Assert
  assert.equal(later.state, 'paused')
  assert.deepEqual(
    later.captures.map(({ stopIndex }) => stopIndex),
    [0, 1],
  )
  assert.equal(later.captures[1]?.facts[0]?.display, '10')
  assert.deepEqual(fake.linesShownIn(project.at('src/Tax.php')), [5])
})
