import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { PhpDebugServer } from '../../phpDebugServer'
import type {
  PausedPhp,
  PhpDebugTarget,
  PhpRunningTest,
  PhpRunOutcome,
} from '../../phpDebugTypes'
import type { PhpPassedStop } from '../../phpTestRuntimeTypes'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

import { type DapClient, dapClientOf } from './dapClientOf'
import type { RealPhp } from './realPhp'
import { removeTestFolder } from './removeTestFolder'

const FIXTURES = resolve(__dirname, '../../../src/tests/fixtures/php')

/** The names of the outermost test object, read as a stand-in for {@link PhpValueReader}. */
const RUNNING_TEST = `(static function (): string {
  $names = null;
  foreach (\\debug_backtrace(\\DEBUG_BACKTRACE_PROVIDE_OBJECT | \\DEBUG_BACKTRACE_IGNORE_ARGS) as $frame)
    if (($frame['object'] ?? null) instanceof \\PHPUnit\\Framework\\TestCase)
      $names = ['testClass' => $frame['object']::class, 'testName' => (new \\ReflectionProperty(\\PHPUnit\\Framework\\TestCase::class, 'methodName'))->getValue($frame['object'])];
  return \\json_encode($names);
})()`

const createReader: PhpDebugTarget['createReader'] = (evaluator) => ({
  async runningTest(): Promise<PhpRunningTest | undefined> {
    return JSON.parse(await evaluator.evaluate(RUNNING_TEST)) ?? undefined
  },
  scopes: async () => [],
  async at(path) {
    // Only names of the tests themselves come here.
    const value = await evaluator.evaluate(`\\json_encode(${path})`)
    return { variable: { name: path, value, type: 'json' } }
  },
  keptSecrets: async () => [],
})

/** What a run under the real Xdebug gave. */
export type XdebugRun = {
  outcome: PhpRunOutcome
  /** Each pause, as `runner total.php:10 $sum=0`. */
  pauses: string[]
  passed: PhpPassedStop[]
  stdout: string
  console: string[]
  server: PhpDebugServer
  dap: DapClient
  /** The run's files, below a folder with a space, `#`, `%` and Japanese letters. */
  project: string
}

/**
 * Runs one test of `fixtures/php/CartTest.php` under {@link PhpDebugServer} with a real PHP and Xdebug, with a stop on a line of `total.php`.
 * @param context - Its end removes the folder.
 * @param options.method - The test.
 * @param options.line - The line of the stop.
 * @param options.isIsolated - Whether the test runs in a process of its own.
 * @param options.breakpoints - What the learner has beside the stop, by file.
 * @param options.settings - Lines of the learner's `php.ini`; `PROJECT` stands for the run's folder.
 * @param options.read - Reads something at the first pause.
 * @param options.atPause - Gives the request a pause is answered with; `continue` when absent.
 */
export async function runUnderXdebug(
  context: TestContext,
  options: {
    real: RealPhp
    method: string
    line?: number
    isIsolated?: boolean
    breakpoints?: Record<string, DebugProtocol.SourceBreakpoint[]>
    settings?: string[]
    atPause?: (count: number, paused: PausedPhp) => string
    /** Reads something at the first pause. */
    read?: (paused: PausedPhp) => Promise<void>
  },
): Promise<XdebugRun> {
  const { real, method, line = 10 } = options
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'codebook-php-test-')))
  context.after(() => removeTestFolder(base))
  const project = join(base, "odd 開発 #1 (a+b) 100%'s")
  cpSync(FIXTURES, project, { recursive: true })
  const settings = join(base, 'settings')
  mkdirSync(settings)
  const pauses: string[] = []
  const passed: PhpPassedStop[] = []
  let outcome: PhpRunOutcome | undefined
  const server = new PhpDebugServer({
    php: real.php,
    connectionToken: 'c0de',
    async writeSettings(port) {
      writeFileSync(
        join(settings, 'codebook.ini'),
        [
          ...(real.isXdebugLoaded
            ? []
            : [`zend_extension="${real.xdebugFile}"`]),
          'xdebug.mode=debug',
          'xdebug.start_with_request=yes',
          'xdebug.client_host=127.0.0.1',
          `xdebug.client_port=${port}`,
          'xdebug.log_level=0',
          'opcache.jit=disable',
          'opcache.jit_buffer_size=0',
          ...(options.settings ?? []).map((line) =>
            line.replace('PROJECT', project),
          ),
          '',
        ].join('\n'),
      )
      // Later files win, so the run's own folder stands last.
      return `${real.scanPath}:${settings}`
    },
    onStarted: () => undefined,
    shownName: `CartTest::${method}`,
    projectRoot: project,
    stops: [{ index: 0, realPath: join(project, 'total.php'), line }],
    hasChanged: () => false,
    test: { testClass: 'Tests\\CartTest', testName: method },
    createReader,
    mask: {
      hide: (text) => text,
      hidePath: (text) => text,
      knownOutput: {
        mask: (text) => text,
        holdback: () => 0,
        onWithheld: () => undefined,
      },
    },
    onContact: () => undefined,
    onPassed: (stop) => passed.push(stop),
    onOutcome: (given) => (outcome = given),
  })
  context.after(() => server.signalTree('SIGKILL'))
  const dap = dapClientOf(server)
  await dap.request('initialize')
  await dap.request('launch', {
    args: [
      join(project, 'runner.php'),
      method,
      options.isIsolated ? 'isolated' : 'here',
    ],
    cwd: project,
    env: real.environment,
  })
  const { 'total.php': beside = [], ...elsewhere } = options.breakpoints ?? {}
  for (const [file, breakpoints] of Object.entries({
    ...elsewhere,
    'total.php': [...beside, { line }],
  }))
    await dap.request('setBreakpoints', {
      source: { path: join(project, file) },
      breakpoints,
    })
  await dap.request('configurationDone')
  while (!outcome) {
    const seen = pauses.length
    await waitUntil(
      () => outcome ?? dap.bodiesOf('stopped').length > seen,
      'the next pause or the end',
    )
    const { paused } = server
    if (outcome || !paused) break
    const sum = await paused.reader.at('$sum ?? null')
    if (seen === 0) await options.read?.(paused)
    const [top] = paused.frames
    pauses.push(
      `${paused.process.role} ${top?.path?.split('/').at(-1)}:${top?.line} ${'variable' in sum ? sum.variable.value : ''}`,
    )
    await dap.request(options.atPause?.(pauses.length, paused) ?? 'continue', {
      threadId: 1,
    })
  }
  const ended = await waitUntil(() => outcome, 'the end of the run')
  const textOf = (category: string): string[] =>
    dap
      .bodiesOf<DebugProtocol.OutputEvent['body']>('output')
      .filter((body) => body.category === category)
      .map(({ output }) => output)
  return {
    outcome: ended,
    pauses,
    passed,
    stdout: textOf('stdout').join(''),
    console: textOf('console'),
    server,
    dap,
    project,
  }
}
