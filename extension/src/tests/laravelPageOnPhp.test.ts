import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { createLaravelRunParts } from '../createLaravelRunParts'
import type { DevelopmentApp } from '../developmentServerAdapter'
import type { LaravelServer, PhpRequestPause } from '../laravelRunTypes'
import { PhpRequestDebugServer } from '../phpRequestDebugServer'
import { PhpValueReader } from '../phpValueReader'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'
import { readPhpCodeLines } from '../utils/readPhpCodeLines'
import { readPhpStop } from '../utils/readPhpStop'
import type { RustLldbEditorApi } from '../vscodeRustLldbDebugger'

import { createViteRepository } from './utils/createViteRepository'
import { fakeLldbEditor } from './utils/fakeLldbDap'
import { freeLoopbackPort } from './utils/freeLoopbackPort'
import { APP_KEY_LINE, laravelDeclaration } from './utils/laravelProject'
import { writeLaravelApplication } from './utils/laravelRealRun'
import {
  pageReachesItsSecondStop,
  pausedAt,
  PHP_FILE,
  PHP_TEXT,
  pressAndLeavePageStop,
} from './utils/laravelRunHarness'
import { laravelRunInService } from './utils/laravelRunInService'
import { loadLaravelRunPartsWith } from './utils/loadLaravelRunPartsWith'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import { runFolders } from './utils/phpTestRunHarness'

const STAMP = 'codebook-request-of-the-page'
const PASSWORD = ['hunter2', 'of', 'the', 'shop'].join('-')
/** What the page's request runs: it holds a secret, tells what it sees of Codebook, and writes only behind the stop. */
const STORE = String.raw`<?php
function store(array $data): string
{
    $password = trim((string) file_get_contents(__DIR__.'/../storage/password'));
    $title = strtoupper($data['title']);

    file_put_contents(__DIR__.'/../storage/saved', $title);
    return $title.' '.json_encode(array_values(array_filter(array_keys($_SERVER), fn ($name) => str_contains($name, 'CODEBOOK'))));
}
header('Content-Type: text/plain');
echo store(['title' => 'tea']);
`

/** A run of a page whose stop lies in PHP: the parts the window makes, this machine's PHP and Xdebug, Codebook's debugger behind a fake editor. */
async function pageRun(
  context: TestContext,
  options: { hasLearnersBreakpoint?: boolean } = {},
) {
  const { root, behave } = await createViteRepository(context)
  await writeLaravelApplication(root)
  writeFileSync(join(root, 'storage/password'), PASSWORD)
  writeFileSync(join(root, 'app/OrderController.php'), STORE)
  writeFileSync(
    join(root, 'public/index.php'),
    "<?php\nif ($_SERVER['REQUEST_URI'] === '/') { echo 'home'; return; }\nrequire __DIR__.'/../app/OrderController.php';\n",
  )
  writeFileSync(
    join(root, '.env'),
    `APP_NAME=Order\nDB_PASSWORD=${PASSWORD}\n${APP_KEY_LINE}`,
  )
  await behave({ port: await freeLoopbackPort(), laravelPlugin: {} })
  const editor = await fakeLldbEditor()
  editor.keepOneBreakpointPerLine()
  if (options.hasLearnersBreakpoint)
    editor.addLearnerBreakpoint(join(root, 'app/OrderController.php'), 7)
  const parts = createLaravelRunParts({
    confirmRun: async () => true,
    runClock: { now: () => performance.now(), set: () => () => undefined },
    readCodeLines: readPhpCodeLines,
    debuggerParts: {
      debugger: new editor.debuggerModule.VscodeRustLldbDebugger(
        editor.host,
        editor.editor as unknown as RustLldbEditorApi,
      ),
      createDebugger: (target) => new PhpRequestDebugServer(target),
      createReader: (evaluator, options) =>
        new PhpValueReader(evaluator, options),
      readStop: readPhpStop,
    },
  })
  const { signal } = context
  const vitePackage = await parts.resolvePackage(root, '.')
  const plan = await parts.plan({
    workspace: root,
    node: process.execPath,
    package: vitePackage,
    configuration: laravelDeclaration(
      [{ path: 'app/OrderController.php', text: STORE, line: 7 }],
      {},
    ),
    descriptor: {
      sources: [
        {
          path: 'app/OrderController.php',
          text: STORE,
          hash: sha256(STORE),
          lineCount: 13,
        },
      ],
    } as unknown as Parameters<typeof parts.plan>[0]['descriptor'],
    signal,
  })
  await parts.confirm(plan, { id: 'run-1', signal })
  let app: DevelopmentApp | undefined
  let server: LaravelServer | undefined
  context.after(async () => {
    await server?.stop()
    await app?.close()
  })
  const { page } = await parts.adapter.start({
    workspace: root,
    vitePackage,
    node: process.execPath,
    record: () => undefined,
    inspectServer: false,
    signal,
    alive: () => signal.throwIfAborted(),
    assertPortFree: async () => undefined,
    onDeclaredPort: () => undefined,
    onApp: (started) => (app = started),
    onStep: () => undefined,
  })
  const pauses: PhpRequestPause[] = []
  const heard: string[] = []
  server = parts.createServer({
    plan,
    runId: 'run-1',
    origin: page!.origin,
    vite: app!,
    events: {
      isOfPage: (stamp) => stamp === STAMP,
      judgeHit: async () => ({
        action: 'pause',
        request: {
          state: 'attributed',
          method: 'GET',
          path: '/store',
          operation: 1,
          basis: 'server-request',
          sentence: 'The page asked.',
        },
      }),
      onHitDropped: () => undefined,
      onSecrets: () => undefined,
      onPause: (pause) => pauses.push(pause),
      onOutput: () => undefined,
      onForeignMove: () => heard.push('foreign move'),
    },
  })
  await server.start(signal)
  const ready = await server.answerOf('/', signal)
  const saved = join(root, 'storage/saved')
  return {
    server,
    app: app!,
    pauses,
    heard,
    ready,
    root,
    saved: (): string | undefined =>
      existsSync(saved) ? readFileSync(saved, 'utf8') : undefined,
    /** The page's own request, answered with its text, or with why it broke off. */
    ask: () =>
      fetch(`${page!.origin.replace('localhost', '127.0.0.1')}/store`, {
        headers: { 'x-codebook-request': STAMP },
      }).then(
        (response) => response.text(),
        () => 'broken off',
      ),
  }
}

// Value: protects=the learner sees PHP stand at the request of their press, with its values and without its secrets, and the application answers as if nobody had looked; fails_when=the stop is run over, a password shows, or the application meets Codebook's header; no_claim=the real editor and a whole Laravel
test('a request of the page pauses in PHP, shows its values, and is answered once it goes on', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const run = await pageRun(context)

  // Act
  const answer = run.ask()
  await waitUntil(() => run.pauses.length > 0, 'the pause', 20_000)
  const [pause] = run.pauses
  assert.ok(pause)
  const savedAtPause = run.saved()
  await run.server.continuePause(pause.identity)

  // Assert
  assert.deepEqual(run.ready, { status: 200 })
  assert.equal(pause.capture.source.line, 7)
  assert.equal(pause.capture.frame.name, 'store')
  assert.equal(savedAtPause, undefined)
  assert.equal(await answer, 'TEA []')
  assert.equal(run.saved(), 'TEA')
  const kept = JSON.stringify(pause.capture)
  assert.match(kept, /TEA/)
  assert.equal(kept.includes(PASSWORD), false)
  assert.deepEqual(run.heard, [])
})

// Value: protects=a run that is stopped at a pause saves nothing in the learner's database; fails_when=PHP goes on with the request once its debugger is gone, or a worker, the port or a folder stays; no_claim=an editor that is killed at the pause
test('a run stopped at a pause ends PHP before the request can go on', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const run = await pageRun(context)
  const answer = run.ask()
  await waitUntil(() => run.pauses.length > 0, 'the pause', 20_000)

  // Act
  const end = await run.server.stop()
  await run.app.close()

  // Assert
  assert.deepEqual(end, {})
  assert.equal(await answer, 'broken off')
  assert.equal(run.saved(), undefined)
  assert.equal(isProcessGroupGone(run.app.pid!), true)
  assert.deepEqual(readdirSync(join(run.root, 'public')), ['index.php'])
  assert.deepEqual(runFolders(), [])
  assert.deepEqual(run.heard, [])
})

// Value: protects=a breakpoint the learner set on the very line of a stop does not end their run: PHP stands there once, for the chat, and the request is answered; fails_when=the pause counts as the learner's, or PHP stands there again; no_claim=the real editor
test('a breakpoint of the learner’s own on the line of a stop leaves the run its pause', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const run = await pageRun(context, { hasLearnersBreakpoint: true })

  // Act
  const answer = run.ask()
  await waitUntil(
    () => run.pauses.length + run.heard.length > 0,
    'the pause',
    20_000,
  )
  const [pause] = run.pauses
  assert.ok(pause, run.heard.join())
  await run.server.continuePause(pause.identity)
  const first = await answer
  const second = await run.ask()

  // Assert
  assert.equal(pause.capture.source.line, 7)
  assert.equal(first, 'TEA []')
  assert.equal(second, 'TEA []')
  assert.equal(run.pauses.length, 1)
  assert.deepEqual(run.heard, [])
})

/** Builds the source of the page's stop into a script of the web root, as an application has it whose pages use no Vite. */
function buildPageScript(root: string, path: string, text: string): void {
  for (const [name, content] of [
    [path, text],
    ['public/js/page.js', `${text}\n//# sourceMappingURL=page.js.map\n`],
    [
      'public/js/page.js.map',
      JSON.stringify({
        version: 3,
        sources: [`../../${path}`],
        sourcesContent: [text],
        names: [],
        mappings: 'AAAA',
      }),
    ],
  ] as const) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), content)
  }
}

/**
 * The whole run of a page over this machine's PHP: the page's browser and its Vite modules are stand-ins, and everything on Laravel's side is what the window loads, from the plan to Xdebug.
 * The page stops first, then PHP at the three lines of {@link PHP_LINES}, then the page again.
 * @param usesVite - Whether the application's pages take their scripts from a Vite; without one PHP serves alone.
 */
async function wholeRun(context: TestContext, usesVite = true) {
  const { root, behave } = await createViteRepository(context)
  await writeLaravelApplication(root)
  await mkdir(dirname(join(root, PHP_FILE)), { recursive: true })
  writeFileSync(join(root, PHP_FILE), PHP_TEXT)
  writeFileSync(
    join(root, 'public/index.php'),
    `<?php\nif ($_SERVER['REQUEST_URI'] === '/orders/create') { echo 'form'; return; }\nrequire __DIR__.'/../${PHP_FILE}';\necho (new OrderController)->store(['title' => ' ${PASSWORD} tea ']);\n`,
  )
  writeFileSync(
    join(root, '.env'),
    `APP_NAME=Order\nDB_PASSWORD=${PASSWORD}\n${APP_KEY_LINE}`,
  )
  await behave({ port: await freeLoopbackPort(), laravelPlugin: {} })
  if (!usesVite) rmSync(join(root, 'resources/views/app.blade.php'))
  const window = await loadLaravelRunPartsWith(
    context,
    await fakeLldbEditor(),
    {
      confirmRun: async () => true,
      runClock: { now: () => performance.now(), set: () => () => undefined },
    },
  )
  const origin = `http://localhost:${await freeLoopbackPort()}`
  let vite: DevelopmentApp | undefined
  context.after(() => vite?.close())
  const run = await laravelRunInService(context, {
    origin,
    stops: [
      { participant: 'server' },
      { participant: 'server' },
      { participant: 'server' },
      { participant: 'browser' },
    ],
    parts: (standIns) => ({
      ...window,
      resolvePackage: () => window.resolvePackage(root, '.'),
      plan: (input) => {
        const { path } = input.configuration.source
        if (!usesVite)
          buildPageScript(
            root,
            path,
            readFileSync(join(input.workspace, path), 'utf8'),
          )
        return window.plan({ ...input, workspace: root })
      },
      adapter: {
        ...standIns.adapter,
        // PHP's web server needs a launcher that keeps its group; the page's modules stay the harness's own.
        start: async (request) => {
          await window.adapter.start({
            ...request,
            workspace: root,
            node: process.execPath,
            onApp: (app) => (vite = app),
          })
          return standIns.adapter.start(request)
        },
      },
      createServer: (input) => window.createServer({ ...input, vite: vite! }),
    }),
  })
  await pressAndLeavePageStop(run.harness)
  return {
    ...run,
    root,
    /** Sends a request of the page to PHP itself, with the stamp the run gave it. */
    post: async (requestId: string, path: string) => {
      const stamp = await run.harness.sent(requestId, 'POST', path)
      return fetch(`${origin.replace('localhost', '127.0.0.1')}${path}`, {
        method: 'POST',
        headers: { 'x-codebook-request': stamp },
      }).then(
        (response) => response.text(),
        () => 'broken off',
      )
    },
  }
}

// Value: protects=the run a learner sees, end to end on Laravel's side: each pause of a real PHP is shown at the line it was declared for, with the values PHP holds there and without a secret, and the finished run is saved and reopens; fails_when=any two of the plan, the debugger, the page's run and the study name or place a stop differently, or the window hands over something else than the run expects; no_claim=a real page, a real editor and a whole Laravel
test('one press pauses in the page, at three lines of a real PHP and in the page again, and the run is saved', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { harness, post, completed, reopenedStudy } = await wholeRun(context)

  // Act
  const answer = post('9', '/orders')
  for (const count of [2, 3, 4]) {
    const { pause } = await pausedAt(harness, 'server', count)
    await harness.run.continue('server', pause)
  }
  pageReachesItsSecondStop(harness)
  const { pause } = await pausedAt(harness, 'browser', 5)
  await harness.run.continue('browser', pause)
  await completed()
  const text = await answer
  const failures = [...harness.run.view().failures]
  const study = await reopenedStudy()

  // Assert
  assert.equal(text, `<h1>${PASSWORD.replace('h', 'H')} tea</h1>`)
  assert.deepEqual(failures, [])
  assert.deepEqual(
    study.observations.map(({ declaredIndex, source, debugger: state }) => [
      declaredIndex,
      source.line,
      state?.frames[0]?.line,
      state?.frames[0]?.name,
    ]),
    [
      [0, 1, 1, 'configured'],
      [1, 7, 7, 'OrderController->store'],
      [2, 8, 8, 'OrderController->store'],
      [3, 10, 10, 'OrderController->store'],
      [4, 1, 1, 'configured'],
    ],
  )
  assert.equal(study.stopsNotReached, undefined)
  assert.equal(
    study.observations[1]?.values["value:$data['title']"],
    "' [masked] tea '",
  )
  assert.equal(JSON.stringify(study).includes(PASSWORD), false)
})

// Value: protects=the same run for an application without a Vite: it is planned, starts, pauses in the page and in PHP, and is saved, and no word of it speaks of Vite; fails_when=a step of the run waits for Vite's modules, the launcher that keeps PHP is missing, or a sentence names a server nobody started; no_claim=a real page and a real editor
test('a page without a Vite pauses in its own script and in PHP, and the run is saved', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { harness, post, completed, reopenedStudy, root } = await wholeRun(
    context,
    false,
  )

  // Act
  const answer = post('9', '/orders')
  for (const count of [2, 3, 4]) {
    const { pause } = await pausedAt(harness, 'server', count)
    await harness.run.continue('server', pause)
  }
  pageReachesItsSecondStop(harness)
  const { pause } = await pausedAt(harness, 'browser', 5)
  await harness.run.continue('browser', pause)
  await completed()
  const view = harness.run.view()
  const study = await reopenedStudy()

  // Assert
  assert.match(await answer, / tea<\/h1>$/)
  assert.deepEqual([...view.failures], [])
  assert.deepEqual(
    study.observations.map(({ declaredIndex, source }) => [
      declaredIndex,
      source.line,
    ]),
    [
      [0, 1],
      [1, 7],
      [2, 8],
      [3, 10],
      [4, 1],
    ],
  )
  assert.doesNotMatch(JSON.stringify(view.laravel), /vite/i)
  assert.equal(existsSync(join(root, 'public/hot')), false)
})

// Value: protects=a request that stood at a stop when the learner pressed Stop does nothing more, and nothing of the run lives on; fails_when=the page's run lets PHP go before it ends it, or ends another server than its own; no_claim=an editor that is killed
test('Stop at a pause of the whole run ends PHP before its request goes on', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { harness, post } = await wholeRun(context)
  const answer = post('9', '/orders')
  await pausedAt(harness, 'server', 2)

  // Act
  await harness.run.stop()

  // Assert
  assert.equal(await answer, 'broken off')
  assert.equal(harness.run.view().laravel?.state, 'ended')
  assert.equal(harness.run.view().laravel?.leftGroup, undefined)
  assert.deepEqual([...harness.run.view().failures], [])
  assert.deepEqual(runFolders(), [])
})
