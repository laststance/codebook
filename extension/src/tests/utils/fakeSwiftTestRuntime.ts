import { StudyError } from '../../errors'
import type { LldbRunCapture } from '../../lldbRunTypes'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import type { PauseIdentity } from '../../runtimeSupport/pauseGate'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type {
  SwiftTestHistorySink,
  SwiftTestResult,
  SwiftTestRuntime,
  SwiftTestView,
} from '../../swiftTestRuntimeTypes'

import { defer } from './defer'
import { SWIFT_PRICE_SOURCE } from './swiftRepositoryFixture'

/** The declared stops of the fixture: `let cut = …` and `return Price(…)` of `discounted`. */
const FAKE_SWIFT_STOPS = [
  { index: 0, path: 'Sources/Price.swift', line: 7 },
  { index: 1, path: 'Sources/Price.swift', line: 8 },
]
export const FAKE_SWIFT_TEST_FUNCTION = 'closure #2 in price tests'
/** The capture of one stop in `discounted`, with the value the declaration of `swiftTestHarness` asks for there: the amount of the struct argument at the first stop, the local `cut` at the second. */
export function swiftStopCapture(
  stopIndex: number,
  shown: string,
): { capture: LldbRunCapture; snapshot: ReplayDebugSnapshot } {
  const { path, line } = FAKE_SWIFT_STOPS[stopIndex]!
  const hash = sha256(SWIFT_PRICE_SOURCE)
  const name = 'discounted(_:by:)'
  return {
    capture: {
      stopIndex,
      source: { path, hash, line, column: 5 },
      frame: { name, line, column: 5 },
      facts: [
        {
          path: stopIndex === 0 ? 'price.amount' : 'cut',
          mode: 'value',
          display: shown,
          type: 'Int',
        },
      ],
      unavailableFacts: [],
      capturedAtMs: 10,
    },
    snapshot: {
      version: 1,
      frames: [
        {
          name,
          line,
          column: 5,
          source: { name: path, text: SWIFT_PRICE_SOURCE, hash, line },
          scopes: [
            { name: 'Locals', variables: stopIndex === 0 ? [0] : [0, 2] },
          ],
        },
      ],
      variables: [
        { name: 'price', value: 'Price', type: 'Price', children: [1] },
        {
          name: 'amount',
          value: stopIndex === 0 ? shown : '200',
          type: 'Int',
          children: [],
        },
        // `cut` exists only from the second stop on.
        ...(stopIndex === 0
          ? []
          : [{ name: 'cut', value: shown, type: 'Int', children: [] }]),
      ],
      limitations: [],
    },
  }
}

/**
 * A `swift-test` run without Xcode, a build or a debugger, driven by a test: it asks, records and pauses in the order {@link OwnedSwiftTestRun} does.
 * Used by the service, Save and history tests through `startFakeSwiftTestRun`.
 * @example run.pauseAt(0, '200'); run.exit({ exitCode: 0 })
 */
export class FakeSwiftTestRuntime implements SwiftTestRuntime {
  readonly id = 'fake-swift-test-run'
  onConfirmed?: () => Promise<SwiftTestHistorySink | undefined>
  history?: SwiftTestHistorySink
  readonly calls: string[] = []
  /** The learner's answer to the dialog; a test that holds it resolves it itself. */
  readonly answer = defer<boolean>()
  private clockMs = 0
  private readonly listeners = new Set<() => void>()
  private current: SwiftTestView & { adapter: 'swiftc-command' } = {
    adapter: 'swiftc-command',
    state: 'preparing',
    command: 'scripts/unit-tests',
    testFile: 'Tests/main.swift',
    testName: 'P2',
    testLine: 13,
    stops: FAKE_SWIFT_STOPS,
    stopsReached: [],
    pauseGeneration: 0,
    captures: [],
    outputTail: [],
    outputTruncated: false,
  }

  async prepare(): Promise<void> {
    this.change({ state: 'confirming' })
    if (!(await this.answer.promise)) {
      const runFailure = new StudyError(
        'SWIFT_TEST_NOT_CONFIRMED',
        'The learner did not confirm this run.',
        undefined,
        undefined,
        undefined,
        { sideEffects: 'none' },
      )
      this.change({ state: 'failed', runFailure })
      throw runFailure
    }
    this.history = await this.onConfirmed?.()
    this.history?.target(0, {
      toolchain: {
        swiftVersion: 'Apple Swift version 6.4.4 (swiftlang-6.4.4.1.2)',
        lldbDapVersion: 'lldb-2100.0.1.9',
      },
      sourceFileCount: 2,
    })
    this.change({ state: 'running' })
  }

  view(): SwiftTestView {
    return { ...this.current }
  }

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener)
    return { dispose: () => this.listeners.delete(listener) }
  }

  async continue(pause: PauseIdentity): Promise<void> {
    this.calls.push(`continue:${pause.generation}`)
    this.change({ state: 'running', pause: undefined })
  }

  async stop(): Promise<void> {
    this.calls.push('stop')
    this.answer.resolve(false)
    this.change({
      state: this.current.result ? 'ended' : 'stopped',
      pause: undefined,
      cleanupConfirmed: true,
    })
  }

  print(text: string): void {
    this.history?.output(this.tick(), 'stdout', text)
  }

  pauseAt(stopIndex: number, amount: string): void {
    const generation = this.current.pauseGeneration + 1
    const { capture, snapshot } = swiftStopCapture(stopIndex, amount)
    this.history?.stop(this.tick(), generation, capture, snapshot)
    this.change({
      state: 'paused',
      testFunction: FAKE_SWIFT_TEST_FUNCTION,
      pauseGeneration: generation,
      stopsReached: [...this.current.stopsReached, stopIndex],
      captures: [...this.current.captures, capture],
      pause: {
        sessionId: 'swift-test-session',
        threadId: 7,
        generation,
        stopIndex,
        captureIndex: this.current.captures.length,
      },
    })
  }

  /** The program exits by itself; `overrides` changes what was observed. */
  exit(overrides: Partial<SwiftTestResult> = {}): void {
    const result: SwiftTestResult = {
      testReached: true,
      testFunction: FAKE_SWIFT_TEST_FUNCTION,
      exitCode: 0,
      testLines: ['ok P2 a discount cuts the price'],
      ...overrides,
    }
    this.history?.end(this.tick(), {
      kind: 'exited',
      result,
      ...this.stopLists(),
    })
    this.change({ state: 'ended', pause: undefined, result })
  }

  private stopLists(): { stopsReached: number[]; stopsNotReached: number[] } {
    const { stopsReached } = this.current
    return {
      stopsReached,
      stopsNotReached: [0, 1].filter((index) => !stopsReached.includes(index)),
    }
  }

  private change(patch: Partial<Omit<SwiftTestView, 'adapter'>>): void {
    this.current = { ...this.current, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  private tick(): number {
    this.clockMs += 5
    return this.clockMs
  }
}
