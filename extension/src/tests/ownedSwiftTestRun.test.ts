import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { access, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { OwnedSwiftTestRun } from '../ownedSwiftTestRun'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { SwiftTestConfiguration } from '../swiftTestConfigSchemas'
import type {
  SwiftTestEnd,
  SwiftTestHistorySink,
  SwiftTestRunQuestion,
  SwiftTestTargetFacts,
} from '../swiftTestRuntimeTypes'
import type { ToolProbe } from '../utils/lldbToolProbe'
import type { RustLldbLaunchInput } from '../vscodeRustLldbDebugger'

import { FakeRustDebugger } from './utils/rustTestRunHarness'
import { swiftPackageRepository } from './utils/swiftPackageFixture'
import {
  noSwiftTools,
  noXctest,
  swiftRepository,
} from './utils/swiftRepositoryFixture'

/** A debugger that runs the built program without debugging it, so the test needs no permission of the system; the test reports the stops. */
class RunningDebugger extends FakeRustDebugger {
  override async launch(
    input: RustLldbLaunchInput,
    signal: AbortSignal,
  ): Promise<void> {
    await super.launch(input, signal)
    // Only a program that runs all its tests has another test's hits to tell apart.
    if (input.testEntry) {
      input.onTestEntered?.('closure #2 in main')
      input.onUnattributedHit?.(0)
      input.onUnattributedHit?.(0)
    }
    const program = spawn(input.executable, [...(input.args ?? [])], {
      cwd: input.cwd,
      env: input.environment,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    // The debugger hands on both channels; the test libraries write to the second one.
    for (const channel of [program.stdout, program.stderr])
      channel.on('data', (chunk: Buffer) => this.output(String(chunk)))
    program.on('close', (code) => this.end(code))
  }
}

/** The answers of a ready Mac without starting a tool. */
function probeAnswering(developerMode: 'enabled' | 'disabled'): ToolProbe {
  const tools = '/Library/Developer/CommandLineTools'
  const answers: Record<string, string> = {
    '-p': tools,
    '--find swiftc': `${tools}/usr/bin/swiftc`,
    '--find clang': `${tools}/usr/bin/clang`,
    '--find lldb-dap': `${tools}/usr/bin/lldb-dap`,
    'swiftc --version': 'Apple Swift version 6.4.4 (swiftlang-6.4.4.3.6)',
    'lldb-dap --version': 'LLVM version 21.0.0',
    '-status': `Developer mode is currently ${developerMode}.`,
  }
  return async (program, args) => ({
    ok: true,
    stdout:
      answers[args.join(' ')] ??
      answers[`${basename(program)} ${args.join(' ')}`] ??
      '',
  })
}

/** A fresh repository with a program that holds its own tests, and the declaration of one of them. */
async function commandTarget(context: TestContext) {
  const repository = await swiftRepository()
  context.after(() => repository.remove())
  return { root: repository.root, configuration: repository.declaration() }
}

/** A run over a fresh repository, its confirmation answered as told, with what its history heard. */
async function swiftRun(
  context: TestContext,
  options: {
    confirms: boolean
    developerMode?: 'enabled' | 'disabled'
    /** Whether the machine's own tools are probed; their Developer Mode reads enabled. */
    usesRealTools?: boolean
    /** The repository and what is declared of it; a program that holds its own tests by default. */
    target?: { root: string; configuration: SwiftTestConfiguration }
  },
) {
  const target = options.target ?? (await commandTarget(context))
  const lldb = new RunningDebugger()
  const questions: SwiftTestRunQuestion[] = []
  const told = {
    target: [] as SwiftTestTargetFacts[],
    output: [] as string[],
    unattributedHits: [] as number[],
    end: [] as SwiftTestEnd[],
  }
  const history: SwiftTestHistorySink = {
    output: (_elapsedMs, _channel, text) => told.output.push(text),
    target: (_elapsedMs, facts) => told.target.push(facts),
    unattributedHit: (stopIndex) => told.unattributedHits.push(stopIndex),
    stop: () => undefined,
    end: (_elapsedMs, end) => told.end.push(end),
  }
  let hasStartedHistory = false
  const answering = probeAnswering(options.developerMode ?? 'enabled')
  const run = new OwnedSwiftTestRun({
    runId: 'swift-run-1',
    workspace: target.root,
    configuration: target.configuration,
    citedSources: [],
    debugger: lldb,
    confirmRun: async (question) => {
      questions.push(question)
      return options.confirms
    },
    onConfirmed: async () => {
      hasStartedHistory = true
      return history
    },
    toolchainDeps: options.usesRealTools
      ? {
          hasSwiftSources: async () => true,
          // Only the switch of the system is answered for it: nothing is debugged here.
          probe: async (program, args, cwd) => {
            if (args[0] === '-status') return answering(program, args, cwd)
            const answer = await new Promise<string>((resolve) => {
              const tool = spawn(program, [...args], { cwd })
              let text = ''
              tool.stdout.on('data', (chunk: Buffer) => (text += String(chunk)))
              tool.on('close', () => resolve(text.trim()))
            })
            return { ok: answer.length > 0, stdout: answer }
          },
        }
      : {
          platform: 'darwin',
          hasSwiftSources: async () => true,
          canonicalizePath: async (path) => path,
          probe: answering,
        },
    runClock: {
      now: () => performance.now(),
      set: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs)
        return (): void => clearTimeout(timer)
      },
    },
  })
  context.after(() => run.stop())
  return {
    run,
    lldb,
    questions,
    told,
    root: target.root,
    hasStartedHistory: () => hasStartedHistory,
  }
}

// Protects from: a script of the project that runs although the learner said no, and from a saved study of a run that never was.
test('a run the learner declines starts no command and leaves no history', async (context) => {
  // Arrange
  const { run, lldb, questions, hasStartedHistory } = await swiftRun(context, {
    confirms: false,
  })

  // Act
  const error: unknown = await run.prepare().then(
    () => undefined,
    (thrown: unknown) => thrown,
  )

  // Assert
  assert.ok(error instanceof StudyError)
  assert.equal(error.code, 'SWIFT_TEST_NOT_CONFIRMED')
  assert.deepEqual(error.details, { reason: 'declined', sideEffects: 'none' })
  assert.deepEqual(questions, [
    {
      runId: 'swift-run-1',
      adapter: 'swiftc-command',
      command: 'scripts/unit-tests',
      testFile: 'Tests/main.swift',
      testName: 'P2',
      testLine: 13,
    },
  ])
  assert.equal(hasStartedHistory(), false)
  assert.equal(lldb.input, undefined)
  assert.equal(run.view().state, 'failed')
})

// Protects from: a debugger that waits behind a password dialog, and from a question asked for a run that cannot start.
test('with Developer Mode off the run fails before the learner is asked', async (context) => {
  // Arrange
  const { run, questions } = await swiftRun(context, {
    confirms: true,
    developerMode: 'disabled',
  })

  // Act
  const error: unknown = await run.prepare().then(
    () => undefined,
    (thrown: unknown) => thrown,
  )

  // Assert
  assert.ok(error instanceof StudyError)
  assert.equal(error.code, 'SWIFT_TEST_FAILED')
  assert.deepEqual(error.details, {
    reason: 'developer-mode-disabled',
    sideEffects: 'none',
  })
  assert.deepEqual(questions, [])
})

// Protects from: a test that runs in another folder, with other arguments or variables than the project gives it, a result that claims more than the program said, and files left behind.
test(
  "the project's test program is built, run as its command runs it, quoted and cleaned up",
  { skip: noSwiftTools() },
  async (context) => {
    // Arrange
    const { run, lldb, told, root } = await swiftRun(context, {
      confirms: true,
      usesRealTools: true,
    })

    // Act
    await run.prepare()
    await waitUntil(
      () => run.view().state === 'ended',
      'the end of the program',
    )
    const launched = lldb.input
    assert.ok(launched)
    await access(launched.executable)
    await run.stop()

    // Assert
    assert.deepEqual(run.view().result, {
      testReached: true,
      testFunction: 'closure #2 in main',
      exitCode: 0,
      testLines: ['ok P2 a discount cuts the price'],
    })
    assert.deepEqual(run.view().unattributedHits, [{ stopIndex: 0, hits: 2 }])
    assert.deepEqual(told.unattributedHits, [0, 0])
    assert.equal(launched.runProfile, 'swift-test')
    assert.equal(launched.cwd, root)
    assert.deepEqual(launched.args, ['--all'])
    assert.equal(launched.environment.PRICE_CURRENCY, 'EUR')
    assert.equal(launched.testEntry?.line, 13)
    assert.equal(told.target[0]?.sourceFileCount, 2)
    assert.deepEqual(told.output, [
      'ok P1 no discount keeps the price\n',
      'ok P2 a discount cuts the price\n',
    ])
    assert.equal(told.end[0]?.kind, 'exited')
    await assert.rejects(access(launched.executable), { code: 'ENOENT' })
    assert.deepEqual((await readdir(root)).sort(), [
      'Sources',
      'Tests',
      'scripts',
    ])
    assert.equal(run.view().cleanupConfirmed, true)
  },
)

// Protects from: a package's test that is built or started in another way than `swift test` does it, so that nothing runs, all tests run, or the replay says nothing about the declared one.
test(
  'one test of a package, of either test library, is built, run alone, and quoted',
  { skip: noXctest() },
  async (context) => {
    // Arrange
    const repository = await swiftPackageRepository()
    context.after(() => repository.remove())
    const bundles: unknown[] = []
    const results: unknown[] = []

    // Act
    for (const testName of [
      'PriceTests.DiscountTests/testCutsPrice',
      'PriceTests.DiscountSuite/cutsPrice()',
    ]) {
      const { run, lldb, told } = await swiftRun(context, {
        confirms: true,
        usesRealTools: true,
        target: {
          root: repository.root,
          configuration: repository.declaration({ testName }),
        },
      })
      await run.prepare()
      await waitUntil(
        () => run.view().state === 'ended',
        'the end of the test runner',
      )
      await run.stop()
      const { result } = run.view()
      bundles.push([
        lldb.input?.cwd,
        lldb.input?.testEntry,
        lldb.input?.testBundle?.path.startsWith(
          join(repository.packageFolder, '.build'),
        ),
        'sourceFileCount' in (told.target[0] ?? {}),
      ])
      results.push({
        testReached: result?.testReached,
        exitCode: result?.exitCode,
        // The library adds how long the test took.
        testLines: result?.testLines.map((line) =>
          line.replace(/^\W+|[ (]+(?:after )?\d.*$/g, ''),
        ),
        ranTheOther: told.output.join('').includes('testKeepsPrice'),
      })
    }

    // Assert
    assert.deepEqual(bundles, [
      [repository.packageFolder, undefined, true, false],
      [repository.packageFolder, undefined, true, false],
    ])
    assert.deepEqual(results, [
      {
        testReached: true,
        exitCode: 0,
        testLines: [
          "Test Case '-[PriceTests.DiscountTests testCutsPrice]' started.",
          "Test Case '-[PriceTests.DiscountTests testCutsPrice]' passed",
        ],
        ranTheOther: false,
      },
      {
        testReached: true,
        exitCode: 0,
        testLines: [
          'Test "a discount cuts the price" started.',
          'Test "a discount cuts the price" passed',
        ],
        ranTheOther: false,
      },
    ])
  },
)
