import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { Protocol } from 'devtools-protocol'

import { VITE_SERVER_REQUEST_READER } from '../constants'
import type {
  DevelopmentApp,
  DevelopmentServerStart,
} from '../developmentServerAdapter'
import { StudyError } from '../errors'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { assessViteWorkspace } from '../utils/assessViteWorkspace'
import { bundleOfViteServerModule } from '../utils/bundleOfViteServerModule'
import { createBundleVerifier } from '../utils/createBundleVerifier'
import { launchViteDevelopmentServer } from '../utils/launchViteDevelopmentServer'

import {
  createViteRepository,
  type StubViteBehavior,
} from './utils/createViteRepository'
import { freeLoopbackPort } from './utils/freeLoopbackPort'

/** The compiled launcher beside the compiled tests' parent folder. */
const LAUNCHER = join(__dirname, '..', 'viteLauncher.js')

/** The server module of the stand-in app: a server function that goes on after an `await`. */
const SERVER_MODULE = 'src/notes.server.js'
const SERVER_SOURCE = `export async function saveNote(body) {
const title = body.trim()
await new Promise((resolve) => setTimeout(resolve, 5))
const note = { id: 2, title }
return note
}
`

/**
 * Starts the product's launcher on the stand-in Vite with one server module, as the Vite adapter does.
 * @param context - The test, whose end stops the server.
 * @param options - Whether the run has a server stop, how the stand-in runs its server module, the app's `dev` script, and a script that runs before the launcher in its process.
 * @returns The start (a promise), the app once it runs, the steps taken and the repository.
 * @example const vite = await startVite(context, { inspectServer: true })
 */
async function startVite(
  context: TestContext,
  options: {
    inspectServer: boolean
    serverModule?: Partial<NonNullable<StubViteBehavior['serverModule']>>
    dev?: string
    beforeLauncher?: string
  },
) {
  const repository = await createViteRepository(context, { dev: options.dev })
  const port = await freeLoopbackPort()
  await repository.behave({
    port,
    serverModule: { file: SERVER_MODULE, ...options.serverModule },
  })
  const stopPath = join(repository.root, SERVER_MODULE)
  await mkdir(dirname(stopPath), { recursive: true })
  await writeFile(stopPath, SERVER_SOURCE)
  const launcher = join(repository.root, 'node_modules/launcher.cjs')
  await writeFile(
    launcher,
    `${options.beforeLauncher ?? ''}\nrequire(${JSON.stringify(LAUNCHER)})\n`,
  )
  const controller = new AbortController()
  const steps: string[] = []
  let app: DevelopmentApp | undefined
  const request: DevelopmentServerStart = {
    workspace: repository.root,
    node: process.execPath,
    record: () => {},
    inspectServer: options.inspectServer,
    signal: controller.signal,
    alive: () => controller.signal.throwIfAborted(),
    assertPortFree: async () => {},
    onDeclaredPort: () => {},
    onApp: (value) => {
      app = value
    },
    onStep: (step) => steps.push(step),
  }
  context.after(() => app?.close())
  const started = launchViteDevelopmentServer(
    request,
    await assessViteWorkspace(
      repository.root,
      process.execPath,
      controller.signal,
    ),
    options.beforeLauncher === undefined ? LAUNCHER : launcher,
  )
  return {
    started,
    steps,
    stopPath,
    port,
    signal: controller.signal,
    app: () => app!,
  }
}

// Protects from: a server stop that never pauses, that cannot say which click it belongs to, or that shows another line than the one that ran because a plugin fetched the module before Vite's own runner.
test("the server code of a click pauses in the launched Vite's own process, names its request after an await and is sealed as its file", async (context) => {
  // Arrange
  const vite = await startVite(context, {
    inspectServer: true,
    serverModule: { fetchedFirst: true },
  })
  await vite.started
  const inspector = await Cdp.connect(
    await vite.app().inspectorEndpoint(vite.signal),
    () => undefined,
  )
  context.after(() => inspector.close())
  const owner = await vite.app().verifyInspector(inspector, vite.signal)
  const scriptUrls = new Map<string, string>()
  inspector.on('Debugger.scriptParsed', ({ scriptId, url }) =>
    scriptUrls.set(scriptId, url),
  )
  const paused = new Promise<Protocol.Debugger.PausedEvent>((resolve) =>
    inspector.on('Debugger.paused', resolve),
  )
  await inspector.request('Debugger.enable', {})
  await inspector.request('Debugger.setBreakpointByUrl', {
    urlRegex: 'src/notes\\.server\\.js$',
    // `const note`: line 4 of the file, after the two lines of the function around it and the runner's own line.
    lineNumber: 6,
  })
  // Act
  const answer = fetch(`http://127.0.0.1:${vite.port}/__fn/saveNote?draft=1`, {
    method: 'POST',
    headers: { 'x-codebook-request': 'the click of this run' },
    body: '  Buy milk ',
  }).then((response) => response.json())
  const [frame] = (await paused).callFrames
  const served = await inspector.request('Debugger.evaluateOnCallFrame', {
    callFrameId: frame!.callFrameId,
    expression: `globalThis.${VITE_SERVER_REQUEST_READER}()`,
    returnByValue: true,
  })
  const { scriptSource } = await inspector.request('Debugger.getScriptSource', {
    scriptId: frame!.location.scriptId,
  })
  await inspector.request('Debugger.resume', {})
  const seal = bundleOfViteServerModule({
    scriptSource,
    scriptUrl: scriptUrls.get(frame!.location.scriptId)!,
    stopPath: vite.stopPath,
    sourceText: SERVER_SOURCE,
    declaredHash: sha256(SERVER_SOURCE),
    pausedLine: frame!.location.lineNumber,
  })
  // Assert
  assert.equal(owner.pid, vite.app().pid)
  assert.equal(owner.isMainThread, true)
  assert.equal(served.result.value, 'the click of this run')
  assert.equal(scriptUrls.get(frame!.location.scriptId), vite.stopPath)
  assert.ok(seal.kind === 'bundle', JSON.stringify(seal))
  assert.equal(
    createBundleVerifier(seal.bundle).originalLine(frame!.location),
    4,
  )
  assert.deepEqual(await answer, { id: 2, title: 'Buy milk' })
})

/** What Node prints for the inspector of another process. */
const CHILD_ANNOUNCEMENT =
  'Debugger listening on ws://127.0.0.1:9/11111111-1111-4111-8111-111111111111'

// Protects from: an app whose dev script opens Node's inspector itself: the run ended with "Vite could not start listening: Inspector is already activated", although the same script starts for page stops.
test('a dev script that opens the inspector itself is attached to there, whatever a child of the app prints', async (context) => {
  // Arrange
  const vite = await startVite(context, {
    inspectServer: true,
    dev: 'NODE_OPTIONS=--inspect=127.0.0.1:0 vite',
    // A child of the app inherits the option and prints its own address into the same output.
    beforeLauncher: `process.stderr.write(${JSON.stringify(`${CHILD_ANNOUNCEMENT}\n`)})`,
  })
  // Act
  await vite.started
  const endpoint = await vite.app().inspectorEndpoint(vite.signal)
  const inspector = await Cdp.connect(endpoint, () => undefined)
  context.after(() => inspector.close())
  const owner = await vite.app().verifyInspector(inspector, vite.signal)
  // Assert
  assert.equal(owner.pid, vite.app().pid)
  assert.equal(owner.isMainThread, true)
  const announced = vite
    .app()
    .outputTail()
    .match(/Debugger listening on (ws:\S+)/g)
  assert.deepEqual(announced, [
    `Debugger listening on ${endpoint}`,
    CHILD_ANNOUNCEMENT,
  ])
})

// Protects from: Codebook connecting to an inspector that every machine of the network can reach, or a run that ends without saying why it does not.
test('an inspector that the dev script opens to the whole network is refused with what to change', async (context) => {
  // Arrange
  // The process keeps its own inspector on loopback and reports the address such a script would give it, so the test opens nothing to the network.
  const vite = await startVite(context, {
    inspectServer: true,
    beforeLauncher: `
      const send = process.send.bind(process)
      process.send = (message, ...rest) =>
        send(
          message.inspectorUrl
            ? { ...message, inspectorUrl: message.inspectorUrl.replace('127.0.0.1', '0.0.0.0') }
            : message,
          ...rest,
        )`,
  })
  // Act
  const error: unknown = await vite.started.catch((cause: unknown) => cause)
  // Assert
  assert.ok(error instanceof StudyError, String(error))
  assert.equal(error.code, 'VITE_LAUNCHER_FAILED')
  assert.equal(
    error.message,
    "The app opens Node's inspector on another address than 127.0.0.1 (for example with --inspect=0.0.0.0 in the dev script's NODE_OPTIONS), and Codebook attaches to a server stop on that address only. Start it with --inspect=127.0.0.1, or without --inspect, for a run with a server stop.",
  )
})

// Protects from: a run that waits for a pause in code Codebook cannot debug, after the app was started and used.
test('server code that Nitro runs in a worker thread is refused by name before the server listens', async (context) => {
  // Arrange
  const vite = await startVite(context, {
    inspectServer: true,
    serverModule: { plugin: 'nitro:main', runsElsewhere: true },
  })
  // Act
  const error: unknown = await vite.started.catch((cause: unknown) => cause)
  // Assert
  assert.ok(error instanceof StudyError, String(error))
  assert.equal(error.code, 'VITE_UNSUPPORTED')
  assert.equal(
    error.message,
    "The server code of this app does not run in the Vite dev server's own process: Nitro runs it in a worker thread (Vite environment ssr). Codebook can pause server code only in the process it starts, so the server stop was refused before the server listened.",
  )
  assert.deepEqual(error.details, {
    reason: 'server-code-outside-vite',
    runtimes: ['Nitro'],
    environments: ['ssr'],
    sideEffects: 'none',
  })
  assert.deepEqual(vite.steps, ['resolving the Vite config'])
})

// Protects from: a page-only run that opens a debugger port on the learner's machine, or that refuses an app whose server code runs elsewhere although no stop lies there.
test('a run of page stops only starts the same app without a debugger and without asking where its server code runs', async (context) => {
  // Arrange
  const vite = await startVite(context, {
    inspectServer: false,
    serverModule: { plugin: 'nitro:main', runsElsewhere: true },
  })
  // Act
  await vite.started
  const origin = await vite.app().ready(vite.signal, '/')
  // Assert
  assert.equal(origin, `http://127.0.0.1:${vite.port}`)
  assert.doesNotMatch(vite.app().outputTail(), /Debugger listening/)
  assert.equal(await readFile(vite.stopPath, 'utf8'), SERVER_SOURCE)
})
