// Real-Chrome integration test of the CDP part of a chrome-extension run (SR8, ER11, CR6).
// Runbook: pnpm --dir extension build && node --test extension/dist/tests/chromeExtensionRealChrome.test.js
// Needs Google Chrome 149 or later (macOS: /Applications, Linux: google-chrome on PATH, or codebook.chromeExecutable's value in CODEBOOK_CHROME_EXECUTABLE).
// In CI (CI=true) a missing or older Chrome fails every test; locally it skips them with the same reason.
// no_claim=js-debug attach and native pause (task 0, N61)
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

import type {
  ExtensionObservation,
  OwnedExtensionBrowser,
  ResolvedExtensionRun,
} from '../chromeExtensionContracts'
import { createExtensionObservationReader } from '../chromeExtensionObservation'
import {
  CHROME_EXTENSION_MIN_VERSION,
  EXTENSION_STOP_WORKERS_BOUND_MS,
} from '../constants'
import { StudyError } from '../errors'
import { launchOwnedExtensionBrowser } from '../runtimeSupport/ownedExtensionBrowser'
import { assertSupportedChromeVersion } from '../runtimeSupport/utils/assertSupportedChromeVersion'
import {
  readCdpString,
  readCdpTargets,
} from '../runtimeSupport/utils/cdpFieldReaders'
import { listProcesses } from '../runtimeSupport/utils/listProcesses'
import { readChromeExecutableVersion } from '../runtimeSupport/utils/readChromeExecutableVersion'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { resolveChromeExecutable } from '../utils/resolveChromeExecutable'

import { removeTestFolder } from './utils/removeTestFolder'

const TEST_TIMEOUT_MS = 60_000
/** How long a started worker may take to be listed; the coverage run of the whole suite once needed more than a second. */
const WORKER_LISTED_WAIT_MS = 15_000
/** How long a test waits for Chrome to activate the fixture's worker version before it times a start: a start of a registration without an activated version does nothing, and on a loaded CI runner activation came late (Cycle 0103 CI1). Under the coverage run of CI, Chrome listed no version at all within 20 s in three cycles (0148, 0151, 0154), so the wait is 60 s: it is a wait for Chrome to be ready, not a bound the tests assert. */
const WORKER_ACTIVATED_WAIT_MS = 60_000
/** How often the activation wait reads the version states again. */
const WORKER_ACTIVATED_POLL_MS = 250
/** The longest one read of the version states waits for Chrome's report after the ServiceWorker domain is on again; the read ends earlier as soon as the extension's versions arrived. */
const WORKER_STATES_REPORT_MAX_MS = 2_000
/**
 * Timeout of the two start tests. Budget: launch up to 20 s + activation wait 60 s (WORKER_ACTIVATED_WAIT_MS) + one state read 2 s (WORKER_STATES_REPORT_MAX_MS) + start wait 15 s (WORKER_LISTED_WAIT_MS) + failure diagnostics 2 s + stopWorkers 10 s = 109 s, so a late activation ends in the diagnostic message and not in the generic timeout.
 */
const START_TEST_TIMEOUT_MS = 130_000
const FIXTURE = join(__dirname, '../../src/tests/fixtures/chrome-extension')
const BROKEN_FIXTURE = join(FIXTURE, 'broken-worker')

type FoundChrome = { executable: string; version: string }

/** Finds Chrome and its major version once per file. */
let chromeSearch: Promise<FoundChrome | string> | undefined

/** Says whether a path is an executable file. */
function isExecutable(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isFile(),
    () => false,
  )
}

/** Looks for Chrome ≥ the minimum; answers the reason text when there is none. */
async function searchChrome(): Promise<FoundChrome | string> {
  const executable = await resolveChromeExecutable(
    process.env.CODEBOOK_CHROME_EXECUTABLE ?? '',
    process.platform,
    process.env.PATH,
    isExecutable,
  )
  let found = 'none'
  if (executable !== undefined && (await isExecutable(executable))) {
    const printed = await promisify(execFile)(executable, ['--version']).then(
      ({ stdout }) => stdout.trim(),
      () => '',
    )
    found = /(\d+)\.\d+\.\d+\.\d+/.exec(printed)?.[0] ?? 'none'
    if (Number(found.split('.')[0]) >= CHROME_EXTENSION_MIN_VERSION)
      return { executable, version: found }
  }
  return `Google Chrome ${CHROME_EXTENSION_MIN_VERSION} or later is needed on the CI runner; found ${found}.`
}

/** Gives Chrome for a test, fails in CI without one, and skips locally. */
async function requireChrome(
  context: TestContext,
): Promise<FoundChrome | undefined> {
  chromeSearch ??= searchChrome()
  const found = await chromeSearch
  if (typeof found !== 'string') return found
  if (process.env.CI === 'true') throw new Error(found)
  context.skip(found)
  return undefined
}

/** The id Chrome derives from an unpacked extension's absolute path: SHA-256, first 32 hex digits mapped 0-f to a-p. */
function idOfPath(path: string): string {
  const digest = createHash('sha256').update(path).digest('hex').slice(0, 32)
  return [...digest]
    .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    .join('')
}

/** Builds the resolved run of a fixture folder. */
async function runOf(
  folder: string,
  overrides: Partial<ResolvedExtensionRun> = {},
): Promise<ResolvedExtensionRun> {
  const root = await realpath(folder)
  const extensionId = idOfPath(root)
  return {
    root,
    extensionId,
    manifestName: 'fixture',
    manifestVersion: '1.0.0',
    permissions: [],
    hostPermissions: [],
    surface: { kind: 'popup', path: 'popup.html' },
    surfaceUrl: `chrome-extension://${extensionId}/popup.html`,
    stops: [],
    clicks: [],
    seed: { bookmarks: [], storage: {} },
    observe: { kind: 'popup' },
    pinnedHashes: {},
    ...overrides,
  }
}

/** Launches Chrome on a fixture in a profile root of the test's own, and closes it when the test ends. */
async function launch(
  context: TestContext,
  chrome: FoundChrome,
  run: ResolvedExtensionRun,
  /** The profile root to use; a fresh temporary folder when omitted. A test that names one can look at it after a failed launch. */
  givenRoot?: string,
): Promise<{ browser: OwnedExtensionBrowser; root: string }> {
  const root =
    givenRoot ??
    (await realpath(await mkdtemp(join(tmpdir(), 'codebook-real-chrome-'))))
  const browser = await launchOwnedExtensionBrowser({
    chromeExecutable: chrome.executable,
    profileRoot: root,
    owner: { hostname: 'real-chrome-test' },
    run,
  }).catch(async (error: unknown) => {
    // A launch that throws returns no browser to close after the test: the temporary folder goes now, so a failed or starved launch leaves nothing behind.
    await removeTestFolder(root)
    throw error
  })
  context.after(async () => {
    await browser.close()
    await removeTestFolder(root)
  })
  return { browser, root }
}

/** Evaluates an expression on an extension page of the browser and returns its JSON value. */
async function evaluateOnPage(
  browser: OwnedExtensionBrowser,
  url: string,
  expression: string,
): Promise<unknown> {
  const created = await browser.cdp.request('Target.createTarget', { url })
  const targetId = readCdpString(created, 'targetId')
  const attached = await browser.cdp.request('Target.attachToTarget', {
    targetId,
    flatten: true,
  })
  const sessionId = readCdpString(attached, 'sessionId')
  // A page that is still loading has no extension API yet: retry a failed evaluation briefly.
  let evaluated: Record<string, unknown> = {}
  for (let attempt = 0; attempt < 20; attempt++) {
    evaluated = await browser.cdp.request(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    )
    if (evaluated.exceptionDetails === undefined) break
    await delay(200)
  }
  await browser.cdp.request('Target.closeTarget', { targetId })
  if (evaluated.exceptionDetails !== undefined)
    throw new Error(
      `evaluation failed: ${JSON.stringify(evaluated.exceptionDetails)}`,
    )
  const result = evaluated.result
  return typeof result === 'object' && result !== null
    ? Reflect.get(result, 'value')
    : undefined
}

/** Lists the targets of the extension by its id. */
async function targetsOf(browser: OwnedExtensionBrowser) {
  const all = readCdpTargets(await browser.cdp.request('Target.getTargets', {}))
  return all.filter((target) =>
    target.url.startsWith(`chrome-extension://${browser.extensionId}/`),
  )
}

/**
 * Reads the states of the extension's worker versions as Chrome reports them, `status/runningStatus` each (`activated/stopped`, `installing/starting`, …).
 * Why: a start of a registration whose version is not activated yet does nothing, and the targets alone cannot tell that from a lost start; the start tests wait for an activated version first and name the states in their failure messages.
 * Called by {@link waitForActivatedWorker} and {@link describeWorkerNotListed}. Turning the ServiceWorker domain off and on again makes Chrome report every current version once more and changes no worker state (the product only sends commands on that session and enables the domain once at launch).
 * The read ends as soon as a report for the extension arrived, else after {@link WORKER_STATES_REPORT_MAX_MS}, so an empty result means no version was reported within that bound.
 * @param browser - The launched browser.
 * @returns The states of the extension's versions, empty when Chrome reported none in time; a failed domain command adds an `error: …` entry after the states collected so far.
 * @example await workerVersionStates(browser) // => ['activated/stopped']
 */
async function workerVersionStates(
  browser: OwnedExtensionBrowser,
): Promise<string[]> {
  const states: string[] = []
  const scriptPrefix = `chrome-extension://${browser.extensionId}/`
  let reportArrived: () => void = () => {}
  const reportPromise = new Promise<void>((resolve) => {
    reportArrived = resolve
  })
  const stopListening = browser.cdp.on(
    'ServiceWorker.workerVersionUpdated',
    (params) => {
      const versions = Array.isArray(params.versions) ? params.versions : []
      for (const version of versions) {
        // Only the fixture's versions count; another extension's worker is not the one started.
        if (
          typeof version === 'object' &&
          version !== null &&
          String(Reflect.get(version, 'scriptURL')).startsWith(scriptPrefix)
        ) {
          states.push(
            `${String(Reflect.get(version, 'status'))}/${String(Reflect.get(version, 'runningStatus'))}`,
          )
          reportArrived()
        }
      }
    },
  )
  try {
    await browser.cdp.request(
      'ServiceWorker.disable',
      {},
      browser.controlSessionId,
    )
    await browser.cdp.request(
      'ServiceWorker.enable',
      {},
      browser.controlSessionId,
    )
    // Chrome reports the current versions right after the domain is turned on again; wait for that report, bounded.
    await Promise.race([reportPromise, delay(WORKER_STATES_REPORT_MAX_MS)])
  } catch (error) {
    // The domain error stays visible next to the states collected so far.
    states.push(`error: ${String(error)}`)
  } finally {
    stopListening()
  }
  return states
}

/**
 * Waits until Chrome reports an activated version of the extension's worker, the precondition of a start that can list it.
 * Called by the real-Chrome start tests before they time {@link OwnedExtensionBrowser.startWorker}.
 * @param browser - The launched browser.
 * @param deadlineAt - The `performance.now()` reading at which the wait ends.
 * @returns The last version states read; they hold an `activated/…` entry unless the deadline passed first.
 * @example await waitForActivatedWorker(browser, performance.now() + WORKER_ACTIVATED_WAIT_MS) // => ['activated/stopped']
 */
async function waitForActivatedWorker(
  browser: OwnedExtensionBrowser,
  deadlineAt: number,
): Promise<string[]> {
  for (;;) {
    const states = await workerVersionStates(browser)
    // An activated version is the precondition; the deadline ends the wait with what was seen.
    if (
      states.some((state) => state.startsWith('activated/')) ||
      performance.now() >= deadlineAt
    )
      return states
    await delay(WORKER_ACTIVATED_POLL_MS)
  }
}

/**
 * Fails the test unless Chrome activates a version of the extension's worker within {@link WORKER_ACTIVATED_WAIT_MS}.
 * Called by the real-Chrome start tests before they time the start: a start of a version Chrome has not activated yet does nothing.
 * @param browser - The launched browser.
 * @returns Resolves once an `activated/…` version was reported.
 * @throws AssertionError naming the version states seen when none was activated in time.
 * @example await assertWorkerActivated(browser)
 */
async function assertWorkerActivated(
  browser: OwnedExtensionBrowser,
): Promise<void> {
  const versions = await waitForActivatedWorker(
    browser,
    performance.now() + WORKER_ACTIVATED_WAIT_MS,
  )
  assert.ok(
    versions.some((state) => state.startsWith('activated/')),
    `Chrome activated no version of the worker in ${WORKER_ACTIVATED_WAIT_MS} ms; versions: ${JSON.stringify(versions)}`,
  )
}

/**
 * Builds the failure message of a start that did not list the worker, with the targets and version states seen.
 * Called by the real-Chrome start tests; a failing read is reported inside the message and never replaces it.
 * @param browser - The launched browser.
 * @param sends - How many starts were sent.
 * @returns The message text.
 * @example await describeWorkerNotListed(browser, 3) // => 'the worker was not listed after 3 sends in 15000 ms; targets: []; versions: ["installing/stopped"]'
 */
async function describeWorkerNotListed(
  browser: OwnedExtensionBrowser,
  sends: number,
): Promise<string> {
  const targets = await targetsOf(browser).catch((error) => [
    `unreadable: ${String(error)}`,
  ])
  const versions = await workerVersionStates(browser).catch((error) => [
    `unreadable: ${String(error)}`,
  ])
  return `the worker was not listed after ${sends} sends in ${WORKER_LISTED_WAIT_MS} ms; targets: ${JSON.stringify(targets)}; versions: ${JSON.stringify(versions)}`
}

/** Reads the extension's local storage on a storage host page. */
function readStorage(browser: OwnedExtensionBrowser): Promise<unknown> {
  return evaluateOnPage(
    browser,
    `chrome-extension://${browser.extensionId}/page.html`,
    'chrome.storage.local.get(null)',
  )
}

// Value: protects=SR28, ER19, TZ3, TZ4 against the real Chrome: install under the derived id, seed that beats the fixture's late onInstalled write, real popup through triggerAction, no worker left for the debugger; fails_when=the id rule, the stop-seed-read-back order, the popup opening or the stop before attach breaks in a Chrome release; no_claim=js-debug attach and native pause (task 0, N61)
test(
  'real Chrome: the fixture installs under its path’s id, the seed survives the extension’s late default, the popup opens and no worker runs',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await runOf(FIXTURE, {
      seed: { bookmarks: [], storage: { viewMode: 'popup' } },
    })
    // Act
    const { browser } = await launch(context, chrome, run)
    // Wait past the fixture's 700 ms late write, which must never have landed.
    // gstack-timing-ok: asserts the fixture's 700 ms late write never lands, so waiting past it is the contract
    await delay(1_500)
    const targets = await targetsOf(browser)
    const storage = await readStorage(browser)
    // Assert
    assert.equal(browser.extensionId, run.extensionId)
    assert.equal(
      targets.some(({ targetId }) => targetId === browser.surfaceTargetId),
      true,
    )
    assert.equal(
      targets.find(({ targetId }) => targetId === browser.surfaceTargetId)?.url,
      `chrome-extension://${run.extensionId}/popup.html`,
    )
    assert.equal(
      targets.some(({ type }) => type === 'service_worker'),
      false,
    )
    assert.deepEqual(storage, { viewMode: 'popup' })
  },
)

// Value: protects=acceptance 4 against the real Chrome: the installed Chrome's own `--version` output is read and accepted by the pre-launch check; fails_when=the real output spelling is not recognised or the reader returns nothing; no_claim=refusal of an old Chrome (unit tests)
test(
  'real Chrome: the installed executable prints a version the pre-launch check accepts',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    // Act
    const printed = await readChromeExecutableVersion(chrome.executable)
    // Assert
    assert.match(printed, /\d+\.\d+\.\d+\.\d+/)
    assert.doesNotThrow(() => assertSupportedChromeVersion(printed))
  },
)

// Value: protects=ER12 against the real Chrome: nested folders and a Unicode title written to Bookmarks before the start are what the extension API reads; fails_when=the fixed template stops being accepted by Chrome or loses nesting, order or characters; no_claim=sync, the bookmark bar, or the permanent folder's own title (Chrome names it per platform: "Other Bookmarks" on macOS, "Other bookmarks" on Linux)
test(
  'real Chrome: seeded nested bookmark folders and a Unicode title are what chrome.bookmarks reads',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await runOf(FIXTURE, {
      surface: { kind: 'page', path: 'page.html' },
      seed: {
        bookmarks: [
          {
            title: 'Reading ノート',
            children: [
              {
                title: 'Docs',
                children: [
                  { title: 'Ünïcode ✓', url: 'https://docs.example/a' },
                ],
              },
            ],
          },
          { title: 'Home', url: 'https://home.example/' },
          { title: 'Empty folder' },
        ],
        storage: {},
      },
    })
    const { browser } = await launch(context, chrome, run)
    // Act
    const tree = await evaluateOnPage(
      browser,
      `chrome-extension://${run.extensionId}/page.html`,
      `chrome.bookmarks.getTree().then((roots) => {
      const outline = (node) => ({ title: node.title, url: node.url, children: node.children?.map(outline) })
      return outline(roots[0].children.find((child) => child.folderType === 'other')).children
    })`,
    )
    // Assert
    assert.deepEqual(tree, [
      {
        title: 'Reading ノート',
        children: [
          {
            title: 'Docs',
            children: [{ title: 'Ünïcode ✓', url: 'https://docs.example/a' }],
          },
        ],
      },
      { title: 'Home', url: 'https://home.example/' },
      { title: 'Empty folder', children: [] },
    ])
  },
)

// Value: protects=TZ3 and the page surface: a page surface opens by createTarget, startWorker brings the worker back as a target of this extension only, and stopWorkers waits until it is gone; fails_when=the surface URL, the target filter by id or the stop-and-wait breaks; no_claim=the worker attaching to a debugger
test(
  'real Chrome: a page surface opens, startWorker starts only this extension’s worker and stopWorkers removes it again',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await runOf(FIXTURE, {
      workerPath: 'worker.js',
      surface: { kind: 'page', path: 'page.html' },
      surfaceUrl: `chrome-extension://${idOfPath(await realpath(FIXTURE))}/page.html`,
    })
    const { browser } = await launch(context, chrome, run)
    // A start of a version Chrome has not activated yet does nothing, so the start is timed only from an activated version.
    await assertWorkerActivated(browser)
    // Chrome may start a newly installed extension's worker by itself while it activates, so the worker is stopped again after the wait.
    await browser.stopWorkers(EXTENSION_STOP_WORKERS_BOUND_MS)
    // The precondition holds right before the start: no worker is listed, so a later listing is the start's doing.
    const before = (await targetsOf(browser)).filter(
      ({ type }) => type === 'service_worker',
    )
    assert.deepEqual(before, [])
    // Act
    // startWorker re-sends the start while the worker is not listed (Chrome can drop one start without an error), so a slow or dropped first start still ends listed.
    const start = await browser.startWorker(
      performance.now() + WORKER_LISTED_WAIT_MS,
    )
    const started = (await targetsOf(browser)).filter(
      ({ type }) => type === 'service_worker',
    )
    // A timeout names what was seen, so a rare failure can be told apart afterwards.
    if (!start.listed)
      assert.fail(await describeWorkerNotListed(browser, start.sends))
    await browser.stopWorkers(EXTENSION_STOP_WORKERS_BOUND_MS)
    const after = (await targetsOf(browser)).filter(
      ({ type }) => type === 'service_worker',
    )
    // Assert
    assert.deepEqual(
      started.map(({ url }) => url),
      [`chrome-extension://${run.extensionId}/worker.js`],
    )
    assert.equal(after.length, 0)
  },
)

// Value: protects=the re-send of ServiceWorker.startWorker is safe: Codebook sends it again to a worker that may already run; fails_when=Chrome answers a start of a running worker by replacing the worker (a new target id) or stopping it; no_claim=a worker with a js-debug session attached
test(
  'real Chrome: a start sent again to a listed worker leaves the same running worker target',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await runOf(FIXTURE, {
      workerPath: 'worker.js',
      surface: { kind: 'page', path: 'page.html' },
      surfaceUrl: `chrome-extension://${idOfPath(await realpath(FIXTURE))}/page.html`,
    })
    const { browser } = await launch(context, chrome, run)
    // A start of a version Chrome has not activated yet does nothing, so the start is timed only from an activated version.
    await assertWorkerActivated(browser)
    const start = await browser.startWorker(
      performance.now() + WORKER_LISTED_WAIT_MS,
    )
    // A timeout names what was seen, so a rare failure can be told apart afterwards.
    if (!start.listed)
      assert.fail(await describeWorkerNotListed(browser, start.sends))
    const workerOf = async () =>
      (await targetsOf(browser)).filter(({ type }) => type === 'service_worker')
    const first = await workerOf()
    // Act
    await browser.cdp.request(
      'ServiceWorker.startWorker',
      { scopeURL: `chrome-extension://${run.extensionId}/` },
      browser.controlSessionId,
    )
    await delay(500)
    const second = await workerOf()
    // Assert
    assert.equal(first.length, 1)
    assert.deepEqual(
      second.map(({ targetId, url }) => [targetId, url]),
      first.map(({ targetId, url }) => [targetId, url]),
    )
  },
)

// Value: protects=the EXTENSION_ID_MISMATCH contract against the real Chrome; fails_when=an id other than Chrome's is accepted; no_claim=a manifest key
test(
  'real Chrome: an expected id that differs from the one Chrome derives fails with EXTENSION_ID_MISMATCH and leaves no folder',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-real-chrome-')),
    )
    context.after(() => removeTestFolder(root))
    const run = await runOf(FIXTURE, { extensionId: 'a'.repeat(32) })
    // Act
    const failure = await launchOwnedExtensionBrowser({
      chromeExecutable: chrome.executable,
      profileRoot: root,
      owner: { hostname: 'real-chrome-test' },
      run,
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    // Assert
    assert.ok(failure instanceof StudyError)
    assert.equal(failure.code, 'EXTENSION_ID_MISMATCH')
    assert.match(
      failure.causeDetail,
      /^expected a{32}, returned [a-p]{32}, root …\/fixtures\/chrome-extension, Chrome Chrome\/\d+/,
    )
    assert.deepEqual(await readdir(root), [])
  },
)

// Value: protects=the test helper's cleanup: a launch that throws leaves no temporary profile root behind (a starved launch once leaked it); fails_when=the helper rethrows without removing its root; no_claim=the product's own profile removal (tested above)
test(
  'real Chrome: the test launch helper removes its profile root when the launch throws',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-real-chrome-')),
    )
    context.after(() => removeTestFolder(root))
    const run = await runOf(FIXTURE, { extensionId: 'a'.repeat(32) })
    // Act
    const failure = await launch(context, chrome, run, root).then(
      () => undefined,
      (error: unknown) => error,
    )
    const rootLeft = await stat(root).then(
      () => true,
      () => false,
    )
    // Assert
    assert.ok(failure instanceof StudyError)
    assert.equal(rootLeft, false)
  },
)

// Value: protects=ER4 against the real Chrome: the shape of a worker that cannot start (installed, but no worker target ever appears); fails_when=Chrome starts reporting such an extension as not loaded, or the worker target appears; no_claim=the error text of the failed registration
test(
  'real Chrome: an extension whose worker has a syntax error installs and starts no worker target',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const root = await realpath(BROKEN_FIXTURE)
    const extensionId = idOfPath(root)
    const run = await runOf(BROKEN_FIXTURE, {
      workerPath: 'worker.js',
      surface: { kind: 'page', path: 'manifest.json' },
      surfaceUrl: `chrome-extension://${extensionId}/manifest.json`,
    })
    // Act
    const { browser } = await launch(context, chrome, run)
    // A worker that cannot start is never listed: a short deadline ends the wait with listed false.
    const start = await browser.startWorker(performance.now() + 1_500)
    const workers = (await targetsOf(browser)).filter(
      ({ type }) => type === 'service_worker',
    )
    // Assert
    assert.equal(browser.extensionId, extensionId)
    assert.equal(start.listed, false)
    assert.deepEqual(workers, [])
  },
)

// Value: protects=SR35, ER18, CR6 against the real Chrome: close leaves no browser process and no profile folder; fails_when=a Chrome process that names the run's profile survives close, or the folder stays; no_claim=a crashed editor (fake-process sweep tests)
test(
  'real Chrome: close ends every process that names the profile and removes the folder',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await runOf(FIXTURE)
    const { browser, root } = await launch(context, chrome, run)
    const namesProfile = async () =>
      (await listProcesses()).filter(({ command }) =>
        command.includes(`--user-data-dir=${browser.profile}`),
      )
    const runningBefore = (await namesProfile()).length
    // Act
    const closing = await browser.close()
    // Assert
    assert.equal(runningBefore > 0, true)
    assert.deepEqual(closing, { profileLeft: false, exitConfirmed: true })
    assert.deepEqual(await namesProfile(), [])
    assert.deepEqual(await readdir(root), [])
  },
)

/** Reads the run's observation through the product reader on the surface session of a launched browser. */
async function observeOnSurface(
  browser: OwnedExtensionBrowser,
  observe: ExtensionObservation,
  surfaceSessionId: () => string | undefined,
) {
  const reader = createExtensionObservationReader({
    cdp: browser.cdp,
    extensionId: browser.extensionId,
    observe,
    surfaceSessionId,
  })
  return reader.read()
}

// Value: protects=ER26, CR9 against the real Chrome: the popup, text and storage observations read what a real popup page and the extension's storage hold, and a missing element or key reads missing; fails_when=a reader command or expression stops working in a Chrome release; no_claim=js-debug attach and native pause (task 0, N61)
test(
  'real Chrome: the popup, text and storage observations read a real popup and missing reads as missing',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await runOf(FIXTURE, {
      seed: { bookmarks: [], storage: { seeded: 'yes' } },
    })
    const { browser } = await launch(context, chrome, run)
    const surfaceSession = await browser.attachSurface()
    const read = (observe: ExtensionObservation) =>
      observeOnSurface(browser, observe, () => surfaceSession)
    // Act
    const text = await read({ kind: 'text', selector: '#go' })
    const noElement = await read({ kind: 'text', selector: '#nothing' })
    const popup = await read({ kind: 'popup' })
    const storage = await read({ kind: 'storage', key: 'seeded' })
    const noKey = await read({ kind: 'storage', key: 'absent' })
    // Assert
    assert.deepEqual(text, { value: 'Go' })
    assert.deepEqual(noElement, { missing: true })
    assert.deepEqual(popup, {
      value: `chrome-extension://${run.extensionId}/popup.html`,
    })
    assert.deepEqual(storage, { value: 'yes' })
    assert.deepEqual(noKey, { missing: true })
  },
)

// Value: protects=SR26, ER26 against the real Chrome: closing the real popup raises Target.targetDestroyed for the surface target on the browser connection, a text read on the closed surface's old session answers unavailable with Chrome's own refusal instead of hanging, and a storage read once the session is forgotten still completes; fails_when=the destroy event is not delivered after discovery is on, or a read after the close hangs or lies; no_claim=the run's own failure handling and the reader's branch without a session (run tests)
test(
  'real Chrome: a closed popup announces itself, a text read on its old session is unavailable and a storage read still completes',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await runOf(FIXTURE, {
      seed: { bookmarks: [], storage: { seeded: 'yes' } },
    })
    const { browser } = await launch(context, chrome, run)
    const surfaceSession = await browser.attachSurface()
    const destroyedTargets: unknown[] = []
    browser.cdp.on('Target.targetDestroyed', (params) =>
      destroyedTargets.push(params.targetId),
    )
    await browser.cdp.request('Target.setDiscoverTargets', { discover: true })
    // Act
    await browser.cdp.request('Target.closeTarget', {
      targetId: browser.surfaceTargetId,
    })
    await waitUntil(
      () => destroyedTargets.includes(browser.surfaceTargetId),
      'the surface target to be reported destroyed',
      WORKER_LISTED_WAIT_MS,
    )
    // The closed surface's old session: Chrome itself answers the read.
    const text = await observeOnSurface(
      browser,
      { kind: 'text', selector: '#go' },
      () => surfaceSession,
    )
    // The run forgets the session once the surface is lost; storage then reads on a page of its own.
    const storage = await observeOnSurface(
      browser,
      { kind: 'storage', key: 'seeded' },
      () => undefined,
    )
    // Assert
    // Chrome words its own refusal; the read names the command that met it.
    assert.equal('unavailable' in text && text.unavailable, true)
    assert.match(
      'cause' in text ? String(text.cause) : '',
      /^Runtime\.evaluate: /,
    )
    assert.deepEqual(storage, { value: 'yes' })
  },
)
