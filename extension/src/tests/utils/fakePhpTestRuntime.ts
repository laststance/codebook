import { StudyError } from '../../errors'
import type { LldbRunCapture } from '../../lldbRunTypes'
import type {
  PhpRunMask,
  PhpTestHistorySink,
  PhpTestRunInput,
  PhpTestRuntime,
  PhpTestView,
} from '../../phpTestRuntimeTypes'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import type { PauseIdentity } from '../../runtimeSupport/pauseGate'
import { sha256 } from '../../runtimeSupport/utils/sha256'

import { defer } from './defer'

/** The code under test of the fixture; line 12 adds an item's price, line 14 gives the total back. */
export const PHP_CART_SOURCE = [
  '<?php',
  '',
  'namespace App;',
  '',
  'final class Cart',
  '{',
  '    private int $total = 0;',
  '',
  '    public function add(array $item): int',
  '    {',
  "        $price = $item['price'];",
  '        $this->total += $price;',
  '',
  '        return $this->total;',
  '    }',
  '}',
  '',
].join('\n')
export const PHP_CART_HASH = sha256(PHP_CART_SOURCE)
/** The test of the fixture, whose one method has a data provider. */
export const PHP_CART_TEST_SOURCE = [
  '<?php',
  '',
  'use App\\Cart;',
  'use PHPUnit\\Framework\\Attributes\\DataProvider;',
  'use PHPUnit\\Framework\\TestCase;',
  '',
  'final class CartTest extends TestCase',
  '{',
  '    public static function items(): array',
  '    {',
  "        return ['one tea' => [['price' => 480], 480]];",
  '    }',
  '',
  "    #[DataProvider('items')]",
  '    public function testTotal(array $item, int $total): void',
  '    {',
  '        $this->assertSame($total, (new Cart())->add($item));',
  '    }',
  '}',
  '',
].join('\n')

/** The declared stops of the fixture: the line that adds the price, and the one that gives the total back. */
const FAKE_PHP_STOPS = [
  { index: 0, path: 'src/Cart.php', line: 12 },
  { index: 1, path: 'src/Cart.php', line: 14 },
]

/** The capture of one stop in `Cart->add`, as {@link PhpValueReader} gives it: the value the declaration asks for, and the stack down to PHPUnit. */
export function phpStopCapture(
  stopIndex: number,
  { shown = '480', dataSet }: { shown?: string; dataSet?: string } = {},
): { capture: LldbRunCapture; snapshot: ReplayDebugSnapshot } {
  const { path, line } = FAKE_PHP_STOPS[stopIndex]!
  const name = 'App\\Cart->add'
  return {
    capture: {
      stopIndex,
      source: { path, hash: PHP_CART_HASH, line, column: 9 },
      frame: { name, line, column: 9 },
      facts: [
        {
          path: stopIndex === 0 ? '$price' : '$this->total',
          mode: 'value',
          display: shown,
          type: 'int',
        },
      ],
      unavailableFacts: [],
      ...(dataSet === undefined ? {} : { dataSet }),
      capturedAtMs: 10,
    },
    snapshot: {
      version: 1,
      frames: [
        {
          name,
          line,
          column: 9,
          source: {
            name: path,
            text: PHP_CART_SOURCE,
            hash: PHP_CART_HASH,
            line,
          },
          scopes: [{ name: 'Locals', variables: [0, 1, 2] }],
        },
        ...[
          {
            name: 'CartTest->testTotal',
            line: 17,
            file: { name: 'CartTest.php', path: 'tests/CartTest.php' },
          },
          {
            name: 'PHPUnit\\Framework\\TestCase->runTest',
            line: 1656,
            file: {
              name: 'TestCase.php',
              path: 'vendor/phpunit/phpunit/src/Framework/TestCase.php',
            },
          },
          { name: '{main}', line: 5, file: { name: 'phpunit' } },
        ].map((caller) => ({
          name: caller.name,
          line: caller.line,
          column: 1,
          recordedLocation: caller.file,
          scopes: [],
        })),
      ],
      variables: [
        { name: '$this', value: 'App\\Cart', type: 'App\\Cart', children: [3] },
        { name: '$item', value: 'array(1)', type: 'array', children: [4] },
        { name: '$price', value: '480', type: 'int', children: [] },
        {
          name: 'total:private',
          value: stopIndex === 0 ? '0' : shown,
          type: 'int',
          children: [],
        },
        { name: "['price']", value: '480', type: 'int', children: [] },
      ],
      limitations: [
        '1 frame below vendor/ was left out.',
        'Values were recorded for the paused function only.',
      ],
    },
  }
}

/** A run's mask that knows the given texts, which can grow, and hides one project folder. */
export function phpMaskOf(secrets: string[], folder: string): PhpRunMask {
  const hidePath = (text: string): string =>
    text.replaceAll(folder, '<workspace>')
  const hide = (text: string): string =>
    secrets.reduce(
      (shown, secret) => shown.replaceAll(secret, '[masked]'),
      hidePath(text),
    )
  return {
    hide,
    hidePath,
    knownOutput: {
      mask: hide,
      holdback: () => Math.max(0, ...secrets.map(({ length }) => length)),
      onWithheld: () => undefined,
    },
  }
}

/**
 * A `php-test` run without PHP, Xdebug or a debugger, driven by a test: it asks, records and pauses in the order {@link OwnedPhpTestRun} does.
 * Used by the service, Save, history and replay tests until a run with a real PHP takes its place.
 * @example run.pauseAt(0); run.exit(0)
 */
export class FakePhpTestRuntime implements PhpTestRuntime {
  readonly id = 'fake-php-test-run'
  readonly calls: string[] = []
  /** The learner's answer to the dialog; a test that holds it resolves it itself. */
  readonly answer = defer<boolean>()
  history?: PhpTestHistorySink | undefined
  private clockMs = 0
  private readonly listeners = new Set<() => void>()
  private current: PhpTestView = {
    state: 'preparing',
    testFile: 'tests/CartTest.php',
    testName: 'testTotal',
    packageRoot: '.',
    stops: FAKE_PHP_STOPS,
    stopsReached: [],
    stopsPassed: [],
    pauseGeneration: 0,
    captures: [],
    outputTail: [],
    outputTruncated: false,
  }

  constructor(
    private readonly onConfirmed: PhpTestRunInput['onConfirmed'],
    private readonly mask: PhpRunMask,
  ) {}

  async prepare(): Promise<void> {
    const target = {
      phpVersion: '8.5.13',
      xdebugVersion: '3.5.3',
      phpunitVersion: '13.4.8',
      runner: 'phpunit',
      testClass: 'CartTest',
    } as const
    this.change({ state: 'confirming', target })
    if (!(await this.answer.promise)) {
      const runFailure = new StudyError(
        'PHP_TEST_NOT_CONFIRMED',
        'The learner declined running the PHP test, so nothing was run.',
        undefined,
        undefined,
        undefined,
        { reason: 'declined', sideEffects: 'none' },
      )
      this.change({ state: 'failed', runFailure })
      throw runFailure
    }
    this.history = await this.onConfirmed?.(this.mask)
    this.history?.target(0, target)
    this.change({ state: 'running' })
  }

  view(): PhpTestView {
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
    const isOver = ['ended', 'stopped'].includes(this.current.state)
    this.change({
      ...(isOver ? {} : { state: 'stopped', stoppedBy: 'codebook' }),
      pause: undefined,
      cleanupConfirmed: true,
    })
  }

  print(text: string): void {
    this.history?.output(this.tick(), 'stdout', text)
  }

  /** The program runs over a declared stop outside the chosen test. */
  passStop(stopIndex: number, count: number): void {
    this.change({ stopsPassed: [{ stopIndex, count }] })
  }

  pauseAt(
    stopIndex: number,
    options: Parameters<typeof phpStopCapture>[1] = {},
  ): void {
    const generation = this.current.pauseGeneration + 1
    const { capture, snapshot } = phpStopCapture(stopIndex, options)
    this.history?.stop(this.tick(), generation, capture, snapshot)
    this.change({
      state: 'paused',
      pauseGeneration: generation,
      stopsReached: [...this.current.stopsReached, stopIndex],
      captures: [...this.current.captures, capture],
      pause: {
        sessionId: 'php-test-session',
        threadId: 1,
        generation,
        stopIndex,
        captureIndex: this.current.captures.length,
      },
    })
  }

  /** PHPUnit ends by itself; `isEndUnseen` when nobody saw PHP end. */
  exit(exitCode: number, { isEndUnseen }: { isEndUnseen?: true } = {}): void {
    const result = { exitCode, expectedExitCode: 0 }
    const unseen = isEndUnseen ? { isEndUnseen } : {}
    this.history?.end(this.tick(), {
      kind: 'exited',
      result,
      ...this.endStops(),
      ...unseen,
    })
    this.change({ state: 'ended', pause: undefined, result, ...unseen })
  }

  /** Xdebug's connection breaks while the test runs. */
  loseConnection(): void {
    const failure = { code: 'PHP_TEST_FAILED', reason: 'connection-lost' }
    this.history?.end(this.tick(), {
      kind: 'failed',
      failure,
      ...this.endStops(),
    })
    this.change({
      state: 'failed',
      pause: undefined,
      runFailure: new StudyError(
        'PHP_TEST_FAILED',
        "The connection to PHP's Xdebug broke while the test ran, so Codebook ended it. What was recorded until then is kept.",
        undefined,
        undefined,
        undefined,
        { reason: failure.reason },
      ),
    })
  }

  /** The learner presses Stop in the debugger's toolbar. */
  learnerStops(): void {
    this.history?.end(this.tick(), {
      kind: 'stopped',
      stoppedBy: 'learner',
      ...this.endStops(),
    })
    this.change({ state: 'stopped', stoppedBy: 'learner', pause: undefined })
  }

  private endStops() {
    const { stopsReached, stopsPassed } = this.current
    return {
      stopsReached,
      stopsNotReached: [0, 1].filter((index) => !stopsReached.includes(index)),
      ...(stopsPassed.length > 0 ? { stopsPassed } : {}),
    }
  }

  private change(patch: Partial<PhpTestView>): void {
    this.current = { ...this.current, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  private tick(): number {
    this.clockMs += 5
    return this.clockMs
  }
}
