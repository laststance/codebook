// Real-Chrome tests of extensions that a build writes: made-up projects are built by their own script with a real bundler, loaded by the product's launch, seeded, and operated.
// Runbook: pnpm --dir extension build && node --test --test-timeout=120000 extension/dist/tests/chromeExtensionBuildsRealChrome.test.js
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { createChromeExtensionActionExecutor } from '../chromeExtensionActionExecutor'
import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import type { ResolvedExtensionRun } from '../chromeExtensionContracts'
import { createExtensionObservationReader } from '../chromeExtensionObservation'
import { ExtensionPauseSet } from '../chromeExtensionPauseSet'
import { CHROME_EXTENSION_MIN_VERSION } from '../constants'
import { StudyError } from '../errors'
import { prepareExtensionSource } from '../extensionSource'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { launchOwnedExtensionBrowser } from '../runtimeSupport/ownedExtensionBrowser'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { resolveChromeExecutable } from '../utils/resolveChromeExecutable'

import { openOwnSurface } from './utils/openOwnSurface'
import { removeTestFolder } from './utils/removeTestFolder'

type OwnedExtensionBrowser = Awaited<
  ReturnType<typeof launchOwnedExtensionBrowser>
>

const TEST_TIMEOUT_MS = 110_000
/** The package.json whose dependencies hold the bundlers the made-up build scripts load. */
const BUNDLERS_FROM = join(__dirname, '../../package.json')

/** Gives Chrome for a test, fails in CI without one, and skips locally. */
async function requireChrome(
  context: TestContext,
): Promise<string | undefined> {
  const executable = await resolveChromeExecutable(
    process.env.CODEBOOK_CHROME_EXECUTABLE ?? '',
    process.platform,
    process.env.PATH,
    (path) =>
      stat(path).then(
        (entry) => entry.isFile(),
        () => false,
      ),
  )
  const printed =
    executable === undefined
      ? ''
      : await promisify(execFile)(executable, ['--version']).then(
          ({ stdout }) => stdout,
          () => '',
        )
  const major = Number(/(\d+)\.\d+\.\d+\.\d+/.exec(printed)?.[1] ?? 0)
  if (major >= CHROME_EXTENSION_MIN_VERSION) return executable
  const reason = `Google Chrome ${CHROME_EXTENSION_MIN_VERSION} or later is needed; found ${printed.trim() || 'none'}.`
  if (process.env.CI === 'true') throw new Error(reason)
  context.skip(reason)
  return undefined
}

/** What the popup of the made-up extension reads: a pinned tab, the history and the synced storage. */
const STATE_SOURCE = `// @ts-nocheck
export async function readState() {
  const tabs = await chrome.tabs.query({ pinned: true })
  const visits = await chrome.history.search({ text: 'manual' })
  const { theme } = await chrome.storage.sync.get('theme')
  const { language } = await chrome.storage.local.get('language')
  return [tabs.length, visits.length, theme, language].join(' ')
}
`
const POPUP_SOURCE = (extension: string) => `// @ts-nocheck
import { readState } from './state${extension}'

readState().then((state) => {
  document.querySelector('#state').textContent = state
})
document.querySelector('form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const { name, size } = event.target.elements
  const answer = await chrome.runtime.sendMessage({
    name: name.value,
    size: size.value,
  })
  document.querySelector('#answer').textContent = answer
})
`
const LABEL_SOURCE = `// @ts-nocheck
export function labelOf(order) {
  return order.size + ' tea for ' + order.name
}
`
/** The worker writes its defaults in the install handler step by step, as one that reads files or the network first does. */
const WORKER_SOURCE = (extension: string) => `// @ts-nocheck
import { labelOf } from './label${extension}'

chrome.runtime.onInstalled.addListener(async () => {
  for (let step = 0; step < 10; step += 1)
    await fetch(chrome.runtime.getURL('manifest.json')).then((answer) => answer.text())
  await chrome.storage.sync.set({ theme: 'default' })
  await chrome.storage.local.set({ language: 'en' })
})
chrome.runtime.onMessage.addListener((order, _sender, sendResponse) => {
  const label = labelOf(order)
  chrome.storage.local.set({ label }).then(() => sendResponse(label))
  return true
})
`
const POPUP_PAGE = (isModule: boolean) => `<!doctype html>
<p id="state">waiting</p>
<form>
  <input name="name" id="name">
  <select name="size" id="size"><option>small</option><option>large</option></select>
</form>
<input type="password" id="pin">
<p id="answer">none</p>
<script ${isModule ? 'type="module" ' : ''}src="popup.js"></script>
`

/** A bundler as a project uses it: the suffix of its sources, how a source names another one, and the build script. */
type Bundler = {
  name: string
  suffix: '.ts' | '.js'
  importSuffix: '' | '.js'
  isModule: boolean
  /** The project's build script, after `load` (a require of the bundlers) was defined. */
  script: string
  /** More files of the project. */
  files?: Record<string, string>
}

const COPY_STATIC = `
import { cpSync } from 'node:fs'
cpSync('static', 'dist', { recursive: true })
`
const ESBUILD: Bundler = {
  name: 'esbuild',
  suffix: '.ts',
  importSuffix: '',
  isModule: false,
  script: `${COPY_STATIC}
await load('esbuild').build({
  entryPoints: ['src/popup.ts', 'src/background.ts'],
  bundle: true,
  outdir: 'dist',
  sourcemap: process.argv.includes('--sourcemap'),
})`,
}
const WEBPACK: Bundler = {
  name: 'webpack',
  suffix: '.js',
  importSuffix: '',
  isModule: false,
  script: `${COPY_STATIC}
const webpack = load('webpack')
const stats = await new Promise((resolve, reject) =>
  webpack({
    mode: 'development',
    devtool: 'source-map',
    context: process.cwd(),
    entry: { popup: './src/popup.js', background: './src/background.js' },
  }, (error, result) => (error ? reject(error) : resolve(result))),
)
if (stats.hasErrors()) throw new Error(stats.toString())`,
}
const TYPESCRIPT: Bundler = {
  name: 'the TypeScript compiler alone',
  suffix: '.ts',
  importSuffix: '.js',
  isModule: true,
  script: `${COPY_STATIC}
import { execFileSync } from 'node:child_process'
execFileSync(process.execPath, [load.resolve('typescript/bin/tsc'), '-p', '.'], { stdio: 'inherit' })`,
  files: {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'es2022',
        module: 'es2022',
        moduleResolution: 'bundler',
        rootDir: 'src',
        outDir: 'dist',
        sourceMap: true,
        inlineSources: true,
        types: [],
      },
      include: ['src'],
    }),
  },
}

/** Writes a made-up project below `projects/order` of a new Git repository. */
async function createProject(
  context: TestContext,
  bundler: Bundler,
  sources: { background: string } = {
    background: WORKER_SOURCE(bundler.importSuffix),
  },
): Promise<{ repositoryRoot: string }> {
  const repositoryRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-extension-builds-')),
  )
  context.after(() => removeTestFolder(repositoryRoot))
  const projectRoot = join(repositoryRoot, 'projects/order')
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name: 'order',
      scripts: { build: 'node build.mjs' },
    }),
    'build.mjs': `import { createRequire } from 'node:module'\nconst load = createRequire(${JSON.stringify(BUNDLERS_FROM)})\n${bundler.script}\n`,
    'static/popup.html': POPUP_PAGE(bundler.isModule),
    'static/second.html': '<!doctype html><title>Second</title>',
    'static/manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Order',
      version: '1.0.0',
      permissions: ['storage', 'tabs', 'history'],
      action: { default_popup: 'popup.html' },
      background: {
        service_worker: 'background.js',
        ...(bundler.isModule ? { type: 'module' } : {}),
      },
    }),
    [`src/state${bundler.suffix}`]: STATE_SOURCE,
    [`src/popup${bundler.suffix}`]: POPUP_SOURCE(bundler.importSuffix),
    [`src/label${bundler.suffix}`]: LABEL_SOURCE,
    [`src/background${bundler.suffix}`]: sources.background,
    ...bundler.files,
  }
  // Every file goes to its own folder of the project.
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(projectRoot, path)), { recursive: true })
    await writeFile(join(projectRoot, path), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: repositoryRoot })
  execFileSync('git', ['add', '.'], { cwd: repositoryRoot })
  return { repositoryRoot }
}

/** Builds and resolves a made-up project as a run does, with two stops in files its entries import. */
async function buildAndResolve(
  repositoryRoot: string,
  bundler: Bundler,
  overrides: Record<string, unknown> = {},
): Promise<ResolvedExtensionRun> {
  const configuration = chromeExtensionConfigSchema.parse({
    version: 1,
    adapter: 'project-build',
    book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
    extensionRoot: 'projects/order',
    build: { folder: 'dist', script: 'build', arguments: ['--sourcemap'] },
    surface: { kind: 'popup' },
    clicks: [
      { title: 'Name', kind: 'text', selector: '#name', text: 'Ada' },
      { title: 'Size', kind: 'choose', selector: '#size', value: 'large' },
      { title: 'Order', kind: 'press', key: 'Enter', selector: '#name' },
    ],
    seed: {
      calls: [
        {
          method: 'chrome.tabs.create',
          arguments: [{ url: 'second.html', active: false }],
        },
        {
          method: 'chrome.tabs.update',
          arguments: [{ $call: 1, field: 'id' }, { pinned: true }],
        },
        {
          method: 'chrome.history.addUrl',
          arguments: [{ url: 'https://docs.example/manual' }],
        },
        {
          method: 'chrome.storage.sync.set',
          arguments: [{ theme: 'dark' }],
        },
      ],
    },
    stops: [
      { path: `src/state${bundler.suffix}`, line: 5, context: 'page' },
      {
        path: `src/label${bundler.suffix}`,
        line: 3,
        context: 'service-worker',
      },
    ],
    observe: { kind: 'text', selector: '#answer' },
    acknowledgedPermissions: ['history', 'tabs'],
    ...overrides,
  })
  const source = await prepareExtensionSource({
    repositoryRoot,
    configuration,
    node: { executable: process.execPath, version: process.versions.node },
  })
  const { surfaceUrl, ...declared } = await resolveChromeExtensionRun({
    repositoryRoot,
    configuration,
    source,
  })
  assert.ok(surfaceUrl)
  return { ...declared, surfaceUrl }
}

/** Launches the product's own browser on a resolved run and opens its surface's own page. */
async function open(
  context: TestContext,
  chromeExecutable: string,
  run: ResolvedExtensionRun,
): Promise<{ browser: OwnedExtensionBrowser; surfaceSessionId: string }> {
  const profileRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-extension-builds-profile-')),
  )
  let browser: OwnedExtensionBrowser | undefined
  context.after(async () => {
    try {
      await browser?.close()
    } finally {
      await removeTestFolder(profileRoot)
    }
  })
  browser = await launchOwnedExtensionBrowser({
    chromeExecutable,
    profileRoot,
    owner: { hostname: 'extension-builds-test' },
    run,
  })
  return { browser, surfaceSessionId: await openOwnSurface(browser) }
}

/** Reads the text of one element of the surface. */
function textOf(
  { browser, surfaceSessionId }: Awaited<ReturnType<typeof open>>,
  run: ResolvedExtensionRun,
  selector: string,
): Promise<unknown> {
  return createExtensionObservationReader({
    cdp: browser.cdp,
    extensionId: run.extensionId,
    observe: { kind: 'text', selector },
    surfaceSessionId: () => surfaceSessionId,
  })
    .read()
    .then((read) => ('value' in read ? read.value : read))
}

/** The executor a run performs its actions with, on the opened surface. */
function executorOf(
  { browser, surfaceSessionId }: Awaited<ReturnType<typeof open>>,
  run: ResolvedExtensionRun,
) {
  return createChromeExtensionActionExecutor({
    cdp: browser.cdp,
    surfaceSessionId,
    extensionId: run.extensionId,
    pauseState: new ExtensionPauseSet(),
    assertActionCurrent: () => {},
    record: () => {},
    roots: { storage: [], workspace: run.root },
    settleMs: 150,
  })
}

for (const bundler of [ESBUILD, WEBPACK, TYPESCRIPT]) {
  // protects=an extension of any bundler runs: its own script builds it, a stop in an original file that an entry imports resolves through the maps, the declared calls seed tabs, history and synced storage over what the install handler wrote, that handler still ends, and text, choose and press drive the popup; fails_when=a bundler's map names are not followed, a seed call does not reach its API or runs before the install handler ended, or an action does nothing; no_claim=js-debug pausing in the original file, bundlers other than these
  test(
    `real Chrome: an extension built by ${bundler.name} starts from the seeded tabs, history and synced storage and answers typed, chosen and pressed actions`,
    { timeout: TEST_TIMEOUT_MS },
    async (context) => {
      const chrome = await requireChrome(context)
      if (!chrome) return
      // Arrange
      const { repositoryRoot } = await createProject(context, bundler)
      const run = await buildAndResolve(repositoryRoot, bundler)
      const surface = await open(context, chrome, run)
      const executor = executorOf(surface, run)
      context.after(() => executor.dispose())
      // Act
      await waitUntil(
        async () => (await textOf(surface, run, '#state')) !== 'waiting',
        'the popup read its state',
        10_000,
      )
      const state = await textOf(surface, run, '#state')
      const outcomes: string[] = []
      for (const click of run.clicks) {
        const receipt = await executor.run(click)
        await receipt.completed
        outcomes.push(receipt.outcome)
      }
      await waitUntil(
        async () => (await textOf(surface, run, '#answer')) !== 'none',
        'the worker answered',
        10_000,
      )
      const answer = await textOf(surface, run, '#answer')
      // Assert
      assert.deepEqual(
        run.stops.map(({ path, line, context: where }) => [path, line, where]),
        [
          [`projects/order/src/state${bundler.suffix}`, 5, 'page'],
          [`projects/order/src/label${bundler.suffix}`, 3, 'service-worker'],
        ],
      )
      assert.equal(state, '1 1 dark en')
      assert.deepEqual(outcomes, ['settled', 'settled', 'settled'])
      assert.equal(answer, 'large tea for Ada')
    },
  )
}

// protects=a build without maps is refused with how to switch them on, before Chrome starts; fails_when=the run starts and its stops never bind, or the reason is missing; no_claim=the switch of every bundler
test('a build that writes no source maps is refused with how to switch them on', async (context) => {
  // Arrange
  const { repositoryRoot } = await createProject(context, ESBUILD)
  // Act
  const refusal = await buildAndResolve(repositoryRoot, ESBUILD, {
    build: { folder: 'dist', script: 'build' },
  }).then(
    () => undefined,
    (error: unknown) => error,
  )
  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'STOP_FILE_NOT_LOADED')
  assert.equal(refusal.details?.reason, 'no-map')
  assert.match(refusal.message, /--sourcemap/)
})

// protects=the names webpack gives its sources reach the debugger with the files they stand for; fails_when=a stop in a webpack build carries no override, so it never binds; no_claim=js-debug applying them
test('a webpack build hands the debugger the file behind each of its source names', async (context) => {
  // Arrange
  const { repositoryRoot } = await createProject(context, WEBPACK)
  const projectRoot = join(repositoryRoot, 'projects/order')
  // Act
  const run = await buildAndResolve(repositoryRoot, WEBPACK)
  // Assert
  assert.deepEqual(run.sourceMapPathOverrides, {
    'webpack:///*': `${projectRoot}/*`,
    'webpack://?:*/*': `${projectRoot}/*`,
    'webpack://order/./src/state.js': join(projectRoot, 'src/state.js'),
    'webpack://order/./src/label.js': join(projectRoot, 'src/label.js'),
  })
})

// protects=the popup opens once a slow worker has set up what it reads, however long that takes; fails_when=the wait is a fixed pause shorter than the worker's work, or ends between two of its steps; no_claim=a worker whose steps lie further apart than the quiet period
test(
  'real Chrome: the popup opens after a worker that needs two seconds at each start has finished',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange: the worker offers its popup only at the end of its own start.
    const { repositoryRoot } = await createProject(context, ESBUILD, {
      background: `// @ts-nocheck
import { labelOf } from './label'

async function start() {
  await chrome.storage.session.set({ ready: 'no' })
  for (let step = 0; step < 20; step += 1)
    await new Promise((resolve) => setTimeout(resolve, 100))
  await chrome.storage.session.set({ ready: labelOf({ size: 'large', name: 'all' }) })
}
start()
`,
    })
    await writeFile(
      join(repositoryRoot, 'projects/order/src/state.ts'),
      `// @ts-nocheck
export async function readState() {
  const { ready } = await chrome.storage.session.get('ready')
  return ready
}
`,
    )
    const run = await buildAndResolve(repositoryRoot, ESBUILD, {
      seed: {},
      stops: [{ path: 'src/state.ts', line: 4, context: 'page' }],
    })
    // Act
    const surface = await open(context, chrome, run)
    await waitUntil(
      async () => (await textOf(surface, run, '#state')) !== 'waiting',
      'the popup read its state',
      10_000,
    )
    // Assert
    assert.equal(await textOf(surface, run, '#state'), 'large tea for all')
  },
)

// protects=a text for a password field is refused with nothing typed and the run stays usable, and says what does work here; fails_when=the secret of the chat is typed, or the advice names the page run's masked box, which an extension run lacks; no_claim=the inputs of a click
test(
  'real Chrome: a text action into a password field is refused and types nothing',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const { repositoryRoot } = await createProject(context, ESBUILD)
    const run = await buildAndResolve(repositoryRoot, ESBUILD, {
      clicks: [{ title: 'Pin', kind: 'text', selector: '#pin', text: '1234' }],
    })
    const surface = await open(context, chrome, run)
    const executor = executorOf(surface, run)
    context.after(() => executor.dispose())
    // Act
    const refusal = await executor.run(run.clicks[0]!).then(
      () => undefined,
      (error: unknown) => error,
    )
    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'SECRET_INPUT_FROM_CHAT')
    assert.equal(refusal.details?.path, 'clicks[0].text')
    const typed = await surface.browser.cdp.request(
      'Runtime.evaluate',
      { expression: "document.querySelector('#pin').value.length" },
      surface.surfaceSessionId,
    )
    assert.deepEqual(typed.result, {
      type: 'number',
      value: 0,
      description: '0',
    })
  },
)
