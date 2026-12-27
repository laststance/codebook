import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { OwnedPhpTestRun } from '../ownedPhpTestRun'
import type { PhpTestEnd } from '../phpTestRuntimeTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'
import type { RustLldbEditorApi } from '../vscodeRustLldbDebugger'

import { fakeLldbEditor } from './utils/fakeLldbDap'
import { folderWith } from './utils/folderWith'
import { declarationFor } from './utils/phpCartProject'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import { runFolders, StandInPhpDebugger } from './utils/phpTestRunHarness'

/** What every PHP of this machine writes that a data set is named after. */
const SECRET = 'hunter2-of-the-shop'

/** A `vendor/bin/phpunit` that keeps names of data sets on the disk as PHPUnit does, unless it is told not to, and runs the method named by the filter with each data set. */
const RECORDING_PHPUNIT = String.raw`<?php
namespace PHPUnit\Framework { abstract class TestCase {} }
namespace {
$options = array_slice($argv, 1);
$file = array_pop($options);
$cache = $options[array_search('--cache-directory', $options, true) + 1];
preg_match('~^/\^(.*)::(\w+)\(~', $options[array_search('--filter', $options, true) + 1], $asked);
require $file;
$class = stripslashes($asked[1]);
foreach ($class::names() as $name => $row) {
    if (!in_array('--do-not-record-test-run-history', $options, true)) {
        file_put_contents($cache.'/test-results', $name);
    }
    (new $class())->{$asked[2]}(...$row);
}
file_put_contents($cache.'/code-coverage', 'kept');
echo "OK, debugged by port ", ini_get('xdebug.client_port'), "\n";
}
`

const PROJECT = {
  'composer.json': '{}',
  '.env': `SHOP_KEY=${SECRET}\n`,
  'phpunit.xml':
    '<phpunit cacheDirectory=".phpunit.cache"><php><env name="APP_ENV" value="testing"/></php><testsuites><testsuite name="t"><directory>tests</directory></testsuite></testsuites></phpunit>',
  'src/Cart.php':
    '<?php\nfunction total(array $prices): int\n{\n    $sum = array_sum($prices);\n\n    return $sum;\n}\n',
  'tests/CartTest.php': String.raw`<?php
namespace Shop\Tests;
use PHPUnit\Framework\TestCase;
require_once __DIR__.'/../src/Cart.php';
class CartTest extends TestCase
{
    public static function names(): iterable { yield '${SECRET}' => [[4, 8]]; }
    #[\PHPUnit\Framework\Attributes\DataProvider('names')]
    public function testTotal(array $prices): void
    {
        $sum = \total($prices);
        if (12 !== $sum) { throw new \LogicException('wrong sum'); }
        if (method_exists($this, 'assertSame')) { $this->assertSame(12, $sum); }
    }
}
`,
}

/** The PHPUnits the test runs with: one written for it, and a real one where the machine names an installed `vendor` folder with it. */
const PHPUNITS = [
  { label: 'a PHPUnit written for this test', vendor: undefined },
  {
    label: 'the PHPUnit of CODEBOOK_PHPUNIT_VENDOR',
    vendor: process.env.CODEBOOK_PHPUNIT_VENDOR,
    skip: process.env.CODEBOOK_PHPUNIT_VENDOR
      ? false
      : 'CODEBOOK_PHPUNIT_VENDOR names no vendor folder with a PHPUnit',
  },
]

/** Answers every connection of Xdebug with "run", until PHP has ended. */
function letItRun(socket: Socket): void {
  let sent = 0
  socket.on('error', () => undefined)
  socket.on('data', (chunk) => {
    // A message ends with a zero byte: the first packet, then "stopping".
    for (const byte of chunk) if (byte === 0) sent += 1
    if (sent >= 2) {
      sent -= 2
      socket.write(`run -i ${process.hrtime.bigint()}\0`)
    }
  })
}

/** A debugger that starts the real PHP with the run's settings and lets it run through. */
class RealPhpDebugger extends StandInPhpDebugger {
  processGroup = 0
  port = 0
  scanPath = ''
  /** What lay in the run's folder when PHP had ended, before anything was removed. */
  leftInFolder: Record<string, string> = {}

  async startRealPhp(): Promise<void> {
    const listener = createServer(letItRun)
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const address = listener.address()
    this.port = typeof address === 'object' && address ? address.port : 0
    listener.once('connection', () => this.target.onContact())
    this.scanPath = await this.target.writeSettings(this.port)
    const { args, cwd, env } = this.launched()
    const child = spawn(this.target.php, args, {
      cwd,
      env: {
        ...env,
        PHP_INI_SCAN_DIR: this.scanPath,
        DBGP_COOKIE: this.target.connectionToken,
      },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.processGroup = child.pid ?? 0
    this.target.onStarted(this.processGroup)
    for (const channel of ['stdout', 'stderr'] as const)
      child[channel].on('data', (chunk) =>
        this.event('output', { category: channel, output: String(chunk) }),
      )
    const [exitCode] = (await once(child, 'close')) as [number]
    const folder = this.scanPath.split(':').at(-1) ?? ''
    this.leftInFolder = textsBelow(folder)
    listener.close()
    this.settle({ kind: 'ended', exitCode })
  }
}

/** Every file below a folder with its text. */
function textsBelow(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .filter((path) => lstatSync(join(folder, path)).isFile())
      .map((path) => [path, readFileSync(join(folder, path), 'latin1')]),
  )
}

/** Says whether something still listens on a port of this machine. */
function isListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

/** Runs the project's one test with the real PHP of this machine. */
async function runProject(context: TestContext, php: string, vendor?: string) {
  const project = await folderWith({
    ...PROJECT,
    ...(vendor
      ? {}
      : {
          'vendor/bin/phpunit': RECORDING_PHPUNIT,
          'vendor/phpunit/phpunit/src/Runner/Version.php':
            "<?php new VersionId('13.4.8', $path);\n",
        }),
  })
  context.after(() => project.dispose())
  if (vendor) symlinkSync(realpathSync(vendor), project.at('vendor'))
  const fake = await fakeLldbEditor()
  const ends: PhpTestEnd[] = []
  let server: RealPhpDebugger | undefined
  const text = PROJECT['src/Cart.php']
  const run = new OwnedPhpTestRun({
    runId: 'php-run-1',
    workspace: project.folder,
    configuration: declarationFor(text),
    citedSources: [
      { path: 'src/Cart.php', text, hash: sha256(text), lineCount: 8 },
    ],
    debugger: new fake.debuggerModule.VscodeRustLldbDebugger(
      fake.host,
      fake.editor as unknown as RustLldbEditorApi,
    ),
    confirmRun: async () => true,
    onConfirmed: async () => ({
      output: () => undefined,
      target: () => undefined,
      stop: () => undefined,
      end: (_elapsedMs, end) => ends.push(end),
    }),
    readCodeLines: async (_compiler, { lines }) => ({ codeLines: [...lines] }),
    createReader: () => assert.fail('nothing pauses here'),
    createDebugger: (target) => {
      server = new RealPhpDebugger(target, () => {
        void server?.startRealPhp()
      })
      return server
    },
    readStop: () => assert.fail('nothing pauses here'),
    env: {
      ...process.env,
      PATH: [dirname(php), process.env.PATH].join(':'),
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
  const before = textsBelow(project.folder)
  await run.prepare()
  await waitUntil(
    () => ['ended', 'failed'].includes(run.view().state),
    'the test to end',
    30_000,
  )
  return { run, project, before, ends, server: server! }
}

for (const { label, vendor, skip } of PHPUNITS)
  // Value: protects=a run of a real PHP leaves the project, the disk, the process list and the port as they were, and no name of a data set goes to the disk while it runs; fails_when=PHPUnit's cache or records come into the project or keep a secret in the run's folder, or a folder, a process or a listener stays; no_claim=what the test itself writes, and a run that pauses
  test(
    `with ${label}, a run leaves no file, no process, no port and no secret behind`,
    { skip },
    async (context) => {
      // Arrange
      const here = await phpWithXdebug()
      if ('skip' in here) {
        context.skip(here.skip)
        return
      }

      // Act
      const { run, project, before, ends, server } = await runProject(
        context,
        here.installation.php,
        vendor,
      )

      // Assert
      const result = { exitCode: 0, expectedExitCode: 0 }
      assert.deepEqual(run.view().result, result, run.view().outputTail.join())
      assert.deepEqual(ends, [
        { kind: 'exited', result, stopsReached: [], stopsNotReached: [0] },
      ])
      assert.deepEqual(textsBelow(project.folder), before)
      const written = Object.entries(server.leftInFolder)
      assert.ok(written.some(([path]) => path === 'codebook.ini'))
      assert.deepEqual(
        written.filter(([, text]) => text.includes(SECRET)),
        [],
      )
      if (!vendor)
        assert.deepEqual(run.view().outputTail, [
          `OK, debugged by port ${server.port}`,
        ])
      assert.equal(isProcessGroupGone(server.processGroup), true)
      assert.equal(await isListening(server.port), false)
      await waitUntil(() => runFolders().length === 0, 'the folder to go')
      assert.equal(existsSync(server.scanPath.split(':').at(-1) ?? ''), false)
    },
  )
