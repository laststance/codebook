// Real-Chrome integration test of the CDP part of a chrome-extension run (SR8, ER11, CR6).
// Runbook: pnpm --dir extension build && node --test extension/dist/tests/chromeExtensionRealChrome.test.js
// Needs Google Chrome 149 or later (macOS: /Applications, Linux: google-chrome on PATH, or codebook.chromeExecutable's value in CODEBOOK_CHROME_EXECUTABLE).
// In CI (CI=true) a missing or older Chrome fails every test; locally it skips them with the same reason.
// The two start tests record every ServiceWorker event of their launch and name it in their failure message (Cycle 0155 task 2);
// CODEBOOK_REAL_CHROME_LOG=1 also has their Chrome write its own log (--enable-logging=stderr --v=1) to the test's standard error.
// no_claim=js-debug attach and native pause (task 0, N61)
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

import type { Protocol } from 'devtools-protocol'

import type {
  ExtensionObservation,
  FlatCdpConnection,
  OwnedExtensionBrowser,
  ResolvedExtensionRun,
} from '../chromeExtensionContracts'
import { createExtensionObservationReader } from '../chromeExtensionObservation'
import {
  CHROME_EXTENSION_MIN_VERSION,
  EXTENSION_STOP_WORKERS_BOUND_MS,
} from '../constants'
import { StudyError } from '../errors'
import { ExtensionRequestRecorder } from '../extensionRequestRecorder'
import { connectFlatCdp } from '../runtimeSupport/flatCdpConnection'
import {
  launchOwnedExtensionBrowser,
  REAL_OWNED_BROWSER_DEPENDENCIES,
  type OwnedBrowserDependencies,
} from '../runtimeSupport/ownedExtensionBrowser'
import { assertSupportedChromeVersion } from '../runtimeSupport/utils/assertSupportedChromeVersion'
import { browserProcessOf } from '../runtimeSupport/utils/browserProcessOf'
import {
  readCdpString,
  readCdpTargets,
} from '../runtimeSupport/utils/cdpFieldReaders'
import { listProcesses } from '../runtimeSupport/utils/listProcesses'
import { readChromeExecutableVersion } from '../runtimeSupport/utils/readChromeExecutableVersion'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { extensionSeedCalls } from '../utils/extensionSeedCalls'
import { resolveChromeExecutable } from '../utils/resolveChromeExecutable'

import { openOwnSurface } from './utils/openOwnSurface'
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
/** Chrome's own log switches, which a recording launch adds when CODEBOOK_REAL_CHROME_LOG is 1: the round after a launch record that does not tell the three answers of Cycle 0155 task 2 apart. */
const CHROME_LOG_SWITCHES =
  process.env.CODEBOOK_REAL_CHROME_LOG === '1'
    ? ['--enable-logging=stderr', '--v=1']
    : []

type FoundChrome = { executable: string; version: string }

/** One line of a launch record: what was reported, when it first was (ms since the launch began), and how often the next reports of its kind said the same again. */
type LaunchRecordLine = {
  kind: string
  text: string
  firstAtMs: number
  lastAtMs: number
  repeats: number
}

/** What a recording launch saw, from the launch's start on; read by a start test's failure message only. */
type LaunchRecord = { startedAt: number; lines: LaunchRecordLine[] }

/**
 * Adds one report to a launch record, or counts it on the record's last line of the same kind when it says the same.
 * Why: the start tests' activation poll turns the ServiceWorker domain off and on up to four times a second, and Chrome reports every current registration and version again each time; one line per report would bury the changes. Called by the recording launch's event listeners, its phase reporter and {@link launchRecording}.
 * @param record - The launch's record.
 * @param kind - What reported: an event's method, `phase` or `launch`.
 * @param text - The report in one line.
 * @example noteInLaunchRecord(record, 'phase', 'phase installing') // record.lines gains { kind: 'phase', text: 'phase installing', firstAtMs: 812, lastAtMs: 812, repeats: 0 }
 */
function noteInLaunchRecord(
  record: LaunchRecord,
  kind: string,
  text: string,
): void {
  const atMs = Math.round(performance.now() - record.startedAt)
  const previous = record.lines.findLast((line) => line.kind === kind)
  // The same report again changes nothing but its count and its last time.
  if (previous?.text === text) {
    previous.repeats += 1
    previous.lastAtMs = atMs
    return
  }
  record.lines.push({ kind, text, firstAtMs: atMs, lastAtMs: atMs, repeats: 0 })
}

/** Reads one field of an event's entry as text, so a partial or malformed report still shows what Chrome sent. @example fieldText({ status: 'activated' }, 'status') // => 'activated' */
function fieldText(entry: unknown, field: string): string {
  return typeof entry === 'object' && entry !== null
    ? String(Reflect.get(entry, field))
    : String(entry)
}

/** Joins the entries of an event's list in one text: `none` for an empty list, the value itself when it is no list. @example entriesText([], String) // => 'none' */
function entriesText(
  entries: unknown,
  entryText: (entry: unknown) => string,
): string {
  if (!Array.isArray(entries)) return `no list: ${JSON.stringify(entries)}`
  return entries.length === 0 ? 'none' : entries.map(entryText).join('; ')
}

/** One registration as the launch record names it: its id, scope, and whether it was deleted. @example registrationText({ registrationId: '0', scopeURL: 'chrome-extension://abc/', isDeleted: false }) // => '0 chrome-extension://abc/' */
function registrationText(registration: unknown): string {
  const field = (
    name: keyof Protocol.ServiceWorker.ServiceWorkerRegistration,
  ): string => fieldText(registration, name)
  return `${field('registrationId')} ${field('scopeURL')}${field('isDeleted') === 'true' ? ' deleted' : ''}`
}

/** One version as the launch record names it: its id, registration, script URL and `status/runningStatus`. @example versionText({ versionId: '1', registrationId: '0', scriptURL: 'chrome-extension://abc/worker.js', status: 'activated', runningStatus: 'running' }) // => '1 of registration 0 chrome-extension://abc/worker.js activated/running' */
function versionText(version: unknown): string {
  const field = (
    name: keyof Protocol.ServiceWorker.ServiceWorkerVersion,
  ): string => fieldText(version, name)
  return `${field('versionId')} of registration ${field('registrationId')} ${field('scriptURL')} ${field('status')}/${field('runningStatus')}`
}

/** One error report as the launch record names it: its message, place and version. @example errorText({ errorMessage: 'Uncaught SyntaxError', sourceURL: 'chrome-extension://abc/worker.js', lineNumber: 1, columnNumber: 7, versionId: '1', registrationId: '0' }) // => 'Uncaught SyntaxError at chrome-extension://abc/worker.js:1:7 (version 1 of registration 0)' */
function errorText(error: unknown): string {
  const field = (
    name: keyof Protocol.ServiceWorker.ServiceWorkerErrorMessage,
  ): string => fieldText(error, name)
  return `${field('errorMessage')} at ${field('sourceURL')}:${field('lineNumber')}:${field('columnNumber')} (version ${field('versionId')} of registration ${field('registrationId')})`
}

/** The ServiceWorker events a recording launch keeps, each with the one line it reads as: every registration, version and error report Chrome sends on the launch's connection. */
const SERVICE_WORKER_EVENT_TEXTS = {
  'ServiceWorker.workerRegistrationUpdated': (params) =>
    `registrations: ${entriesText(params.registrations, registrationText)}`,
  'ServiceWorker.workerVersionUpdated': (params) =>
    `versions: ${entriesText(params.versions, versionText)}`,
  'ServiceWorker.workerErrorReported': (params) =>
    `error: ${errorText(params.errorMessage)}`,
} satisfies Record<string, (params: Record<string, unknown>) => string>

/**
 * Starts Chrome as the product's `spawnBrowser` does, with {@link CHROME_LOG_SWITCHES} before the product's switches and Chrome's standard error on the test's, for a recording launch that asked for Chrome's own log.
 * Called through {@link recordingDependencies} only when CODEBOOK_REAL_CHROME_LOG is 1; every other launch starts Chrome with the product's own spawn.
 * @param executable - The Chrome executable.
 * @param args - The product's switches.
 * @returns The browser process.
 * @example spawnLoggingBrowser('/opt/google/chrome/chrome', ['--headless=new', 'about:blank']) // Chrome starts with --enable-logging=stderr --v=1 first
 */
const spawnLoggingBrowser: OwnedBrowserDependencies['spawnBrowser'] = (
  executable,
  args,
) =>
  browserProcessOf(
    spawn(executable, [...CHROME_LOG_SWITCHES, ...args], {
      stdio: ['ignore', 'ignore', 'inherit'],
      windowsHide: true,
      // As in the product: on POSIX the browser leads its own process group, so the close ends its helpers too.
      detached: process.platform !== 'win32',
    }),
  )

/**
 * Builds the dependencies of a recording launch: the product's own ({@link REAL_OWNED_BROWSER_DEPENDENCIES}), so the start tests launch the browser learners get, with every ServiceWorker event of the browser connection noted from the moment the connection exists.
 * Why: Chrome reports what it registered and activated only to a listener that is there when it sends the report, and the connection is the earliest place a test can listen, before the extension is installed (Cycle 0155 task 2). Only `connect` differs, and `spawnBrowser` when {@link CHROME_LOG_SWITCHES} has Chrome write its own log to the test's standard error ({@link spawnLoggingBrowser}).
 * Called by {@link launch} for a launch with a record, which only the two start tests ask for.
 * @param record - The record the events go to.
 * @returns The dependencies to launch with.
 * @example await launchOwnedExtensionBrowser(options, recordingDependencies(record))
 */
function recordingDependencies(record: LaunchRecord): OwnedBrowserDependencies {
  return {
    ...REAL_OWNED_BROWSER_DEPENDENCIES,
    connect: async (url, timeoutMs) => {
      const cdp = await REAL_OWNED_BROWSER_DEPENDENCIES.connect(url, timeoutMs)
      observeServiceWorkerEvents(cdp, record)
      return cdp
    },
    // Chrome's own log needs its switches and the test's standard error; without it the product's own spawn starts Chrome.
    ...(CHROME_LOG_SWITCHES.length > 0 && {
      spawnBrowser: spawnLoggingBrowser,
    }),
  }
}

/** Notes every event of {@link SERVICE_WORKER_EVENT_TEXTS} that the connection receives, on any session, in the launch record; called by the recording launch's `connect` before anything is installed. @example observeServiceWorkerEvents(cdp, record) */
function observeServiceWorkerEvents(
  cdp: FlatCdpConnection,
  record: LaunchRecord,
): void {
  for (const [method, eventText] of Object.entries(SERVICE_WORKER_EVENT_TEXTS))
    cdp.on(method, (params) =>
      noteInLaunchRecord(record, method, eventText(params)),
    )
}

/**
 * Describes, for a start test's failure message, what the recording launch saw: every ServiceWorker event and launch phase since the launch began, then every target of the browser now, as type and url.
 * Why: the three answers of Cycle 0155 task 2 read apart here: no registration event at all (the install or Chrome's own start), a version that reached `activated` while the poll read none (the test's read), or a version that stopped short of `activated` or an error report (an activation failure).
 * Called by {@link assertWorkerActivated} and {@link describeWorkerNotListed} only when they fail, so a passing test prints nothing new. A target list that cannot be read is named in the text instead.
 * @param browser - The launched browser.
 * @param record - Its launch record.
 * @returns The text to append to the failure message, starting with a line break.
 * @example
 * await describeLaunchRecord(browser, record)
 * // => '\nServiceWorker events and launch phases, in ms since the launch began (now +61840):\n  +0 phase launching\n  …\nall targets: [{"type":"page","url":"about:blank"}]'
 */
async function describeLaunchRecord(
  browser: OwnedExtensionBrowser,
  record: LaunchRecord,
): Promise<string> {
  const targets = await browser.cdp.request('Target.getTargets', {}).then(
    (answer) => readCdpTargets(answer).map(({ type, url }) => ({ type, url })),
    (error: unknown) => [`unreadable: ${String(error)}`],
  )
  const lines = record.lines.map(
    ({ text, firstAtMs, lastAtMs, repeats }) =>
      `  +${firstAtMs} ${text}${repeats > 0 ? ` (the same ${repeats} more time${repeats === 1 ? '' : 's'}, last at +${lastAtMs})` : ''}`,
  )
  return [
    '',
    `ServiceWorker events and launch phases, in ms since the launch began (now +${Math.round(performance.now() - record.startedAt)}):`,
    ...lines,
    `all targets: ${JSON.stringify(targets)}`,
  ].join('\n')
}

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
    seed: [],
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
  /** The record that notes this launch's ServiceWorker events and phases ({@link launchRecording}); a launch with one still runs on the product's own dependencies, observed at the connection ({@link recordingDependencies}). */
  record?: LaunchRecord,
): Promise<{ browser: OwnedExtensionBrowser; root: string }> {
  const root =
    givenRoot ??
    (await realpath(await mkdtemp(join(tmpdir(), 'codebook-real-chrome-'))))
  const browser = await launchOwnedExtensionBrowser(
    {
      chromeExecutable: chrome.executable,
      profileRoot: root,
      owner: { hostname: 'real-chrome-test' },
      run,
      // A recording launch notes its phases beside its events, so the record shows when the install began.
      onPhase: record
        ? (phase): void => noteInLaunchRecord(record, 'phase', `phase ${phase}`)
        : undefined,
    },
    record ? recordingDependencies(record) : undefined,
  ).catch(async (error: unknown) => {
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

/**
 * Launches like {@link launch}, with a record of every ServiceWorker event and phase of the launch, for a start test's failure message.
 * Why: the start tests fail on CI only, with "Chrome activated no version of the worker in 60000 ms; versions: []" (Cycle 0155 task 2), and the poll alone cannot tell whether Chrome registered the fixture's worker at all.
 * Called by the two real-Chrome start tests.
 * @param context - The test, which closes the browser when it ends.
 * @param chrome - The Chrome to launch.
 * @param run - The fixture's run.
 * @returns The browser and its record; the record's clock starts as the launch begins.
 * @example const { browser, record } = await launchRecording(context, chrome, run)
 */
async function launchRecording(
  context: TestContext,
  chrome: FoundChrome,
  run: ResolvedExtensionRun,
): Promise<{ browser: OwnedExtensionBrowser; record: LaunchRecord }> {
  const record: LaunchRecord = { startedAt: performance.now(), lines: [] }
  const { browser } = await launch(context, chrome, run, undefined, record)
  noteInLaunchRecord(record, 'launch', 'launch returned')
  return { browser, record }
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
 * @param record - The launch's record, named in the failure message ({@link describeLaunchRecord}).
 * @returns Resolves once an `activated/…` version was reported.
 * @throws AssertionError naming the version states seen when none was activated in time, then the launch's ServiceWorker events and the browser's targets.
 * @example await assertWorkerActivated(browser, record)
 */
async function assertWorkerActivated(
  browser: OwnedExtensionBrowser,
  record: LaunchRecord,
): Promise<void> {
  const versions = await waitForActivatedWorker(
    browser,
    performance.now() + WORKER_ACTIVATED_WAIT_MS,
  )
  const isActivated = versions.some((state) => state.startsWith('activated/'))
  // The record and the target list are read for a failure only: a passing test sends no command more and prints nothing new.
  const launchRecordText = isActivated
    ? ''
    : await describeLaunchRecord(browser, record)
  assert.ok(
    isActivated,
    `Chrome activated no version of the worker in ${WORKER_ACTIVATED_WAIT_MS} ms; versions: ${JSON.stringify(versions)}${launchRecordText}`,
  )
}

/**
 * Builds the failure message of a start that did not list the worker, with the targets and version states seen, then the launch's ServiceWorker events and the browser's targets.
 * Called by the real-Chrome start tests; a failing read is reported inside the message and never replaces it.
 * @param browser - The launched browser.
 * @param sends - How many starts were sent.
 * @param record - The launch's record ({@link describeLaunchRecord}).
 * @returns The message text.
 * @example await describeWorkerNotListed(browser, 3, record) // => 'the worker was not listed after 3 sends in 15000 ms; targets: []; versions: ["installing/stopped"]\nServiceWorker events and launch phases, …'
 */
async function describeWorkerNotListed(
  browser: OwnedExtensionBrowser,
  sends: number,
  record: LaunchRecord,
): Promise<string> {
  const targets = await targetsOf(browser).catch((error) => [
    `unreadable: ${String(error)}`,
  ])
  const versions = await workerVersionStates(browser).catch((error) => [
    `unreadable: ${String(error)}`,
  ])
  return `the worker was not listed after ${sends} sends in ${WORKER_LISTED_WAIT_MS} ms; targets: ${JSON.stringify(targets)}; versions: ${JSON.stringify(versions)}${await describeLaunchRecord(browser, record)}`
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
      seed: extensionSeedCalls({ storage: { viewMode: 'popup' } }),
    })
    // Act
    const { browser } = await launch(context, chrome, run)
    // Wait past the fixture's 700 ms late write, which must never have landed.
    // gstack-timing-ok: asserts the fixture's 700 ms late write never lands, so waiting past it is the contract
    await delay(1_500)
    const targets = await targetsOf(browser)
    // The popup stays the popup of the action when it goes from the waiting page to its own.
    const surfaceSession = await openOwnSurface(browser)
    const popup = await browser.cdp.request(
      'Runtime.evaluate',
      {
        expression:
          "chrome.extension.getViews({ type: 'popup' }).map((view) => view.location.href + ' ' + (view === window)).join()",
      },
      surfaceSession,
    )
    // Last, since the page it opens and closes takes the popup away.
    const storage = await readStorage(browser)
    // Assert
    assert.equal(browser.extensionId, run.extensionId)
    assert.equal(
      targets.some(({ targetId }) => targetId === browser.surfaceTargetId),
      true,
    )
    assert.equal(
      targets.find(({ targetId }) => targetId === browser.surfaceTargetId)?.url,
      `chrome-extension://${run.extensionId}/manifest.json`,
    )
    assert.equal(
      Reflect.get(popup.result ?? {}, 'value'),
      `chrome-extension://${run.extensionId}/popup.html true`,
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
      seed: extensionSeedCalls({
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
      }),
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

// Value: protects=TZ3 and the page surface: a page surface opens by createTarget, startWorker brings the worker back as a target of this extension only, and stopWorkers waits until it is gone; fails_when=the surface URL, the target filter by id or the stop-and-wait breaks; no_claim=the worker attaching to a debugger; why_changed=Cycle 0155 task 2: a failed activation or listing also names every ServiceWorker event since the launch began and the browser's targets (the launch's dependencies are the product's parts, rebuilt to listen on its connection)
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
    const { browser, record } = await launchRecording(context, chrome, run)
    // A start of a version Chrome has not activated yet does nothing, so the start is timed only from an activated version.
    await assertWorkerActivated(browser, record)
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
      assert.fail(await describeWorkerNotListed(browser, start.sends, record))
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

/** Writes a small extension that opens its own settings page as soon as it is installed, as extensions with a welcome or settings page do; Chrome shows that page in the blank tab it finds. */
async function extensionWithInstallPage(context: TestContext): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-install-page-')),
  )
  context.after(() => removeTestFolder(folder))
  await writeFile(
    join(folder, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'Reading list',
      version: '1.0',
      permissions: ['storage'],
      action: { default_popup: 'popup.html' },
      options_ui: { page: 'settings.html', open_in_tab: true },
      background: { service_worker: 'worker.js' },
    }),
  )
  await writeFile(
    join(folder, 'worker.js'),
    'chrome.runtime.onInstalled.addListener(() => chrome.runtime.openOptionsPage())\n',
  )
  await writeFile(join(folder, 'settings.html'), '<h1>Settings</h1>\n')
  await writeFile(join(folder, 'popup.html'), '<h1>Popup</h1>\n')
  return folder
}

// Value: protects=an extension that opens its settings page at its install can be run: Chrome shows that page in Codebook's own blank tab, and closing it as a copy ended Codebook's session with it; fails_when=the launch ends with "Session with given id not found", two pages stay at the surface url, or Codebook's session is gone afterwards; no_claim=js-debug attach
test(
  'real Chrome: an extension that opens its own settings page when it is installed runs on that page',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await extensionWithInstallPage(context)
    const surfaceUrl = `chrome-extension://${idOfPath(folder)}/settings.html`
    const run = await runOf(folder, {
      workerPath: 'worker.js',
      surface: { kind: 'page', path: 'settings.html' },
      surfaceUrl,
      seed: [],
    })
    // Act
    const { browser, record } = await launchRecording(context, chrome, run)
    await assertWorkerActivated(browser, record)
    // A start goes over the session of Codebook's own tab.
    const start = await browser.startWorker(
      performance.now() + WORKER_LISTED_WAIT_MS,
    )
    await openOwnSurface(browser)
    // Assert
    const pages = (await targetsOf(browser)).filter(
      ({ type }) => type === 'page',
    )
    assert.deepEqual(
      pages.map(({ url }) => url),
      [surfaceUrl],
    )
    assert.equal(browser.closedDuplicateSurfacePages, 1)
    assert.equal(start.listed, true)
  },
)

// Value: protects=the popup of an extension that opens another page at its install still opens: the action needs a blank tab, and the extension's page had taken the only one; fails_when=the launch ends with POPUP_NOT_OPENED; no_claim=js-debug attach
test(
  'real Chrome: the popup of an extension that opens its settings page when it is installed still opens',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await extensionWithInstallPage(context)
    const surfaceUrl = `chrome-extension://${idOfPath(folder)}/popup.html`
    const run = await runOf(folder, {
      workerPath: 'worker.js',
      surface: { kind: 'popup', path: 'popup.html' },
      surfaceUrl,
      seed: [],
    })
    // Act
    const { browser } = await launchRecording(context, chrome, run)
    await openOwnSurface(browser)
    // Assert
    const pages = (await targetsOf(browser)).filter(
      ({ type }) => type === 'page',
    )
    assert.deepEqual(
      pages.map(({ url }) => url),
      [surfaceUrl],
    )
    assert.equal(browser.closedDuplicateSurfacePages, 1)
  },
)

// Value: protects=a popup whose manifest names a view behind ? and # opens and is found by that address; fails_when=the launch ends with POPUP_NOT_OPENED because Chrome names the page otherwise; no_claim=js-debug attach
test(
  'real Chrome: a popup that the manifest opens at a view of its page is found at that view',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await extensionWithInstallPage(context)
    const manifestPath = join(folder, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.action = { default_popup: 'popup.html?view=popup#/home' }
    await writeFile(manifestPath, JSON.stringify(manifest))
    const surfaceUrl = `chrome-extension://${idOfPath(folder)}/popup.html?view=popup#/home`
    const run = await runOf(folder, {
      workerPath: 'worker.js',
      surface: { kind: 'popup', path: 'popup.html' },
      surfaceUrl,
      seed: [],
    })
    // Act
    const { browser } = await launchRecording(context, chrome, run)
    await openOwnSurface(browser)
    // Assert
    const popup = (await targetsOf(browser)).find(
      ({ targetId }) => targetId === browser.surfaceTargetId,
    )
    assert.equal(popup?.url, surfaceUrl)
  },
)

/** Writes a small extension whose page connects to its worker again whenever the connection ends, as a side panel with a live status does. */
async function extensionWithReconnectingPage(
  context: TestContext,
): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-reconnecting-page-')),
  )
  context.after(() => removeTestFolder(folder))
  await writeFile(
    join(folder, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'Reading list',
      version: '1.0',
      action: { default_popup: 'panel.html' },
      background: { service_worker: 'worker.js' },
    }),
  )
  await writeFile(
    join(folder, 'worker.js'),
    'chrome.runtime.onConnect.addListener((port) => port.postMessage("here"))\n',
  )
  await writeFile(
    join(folder, 'panel.html'),
    '<h1>Panel</h1><script src="panel.js"></script>\n',
  )
  await writeFile(
    join(folder, 'panel.js'),
    'function connect() { chrome.runtime.connect().onDisconnect.addListener(connect) }\nconnect()\n',
  )
  return folder
}

// Value: protects=a page that connects to its worker again whenever the connection ends can be run: the worker never stayed stopped beside it, and the launch gave up after 10 s; fails_when=the launch ends with "did not stop in time", or a worker still runs when the debugger would attach; no_claim=js-debug attach
test(
  'real Chrome: a page that connects to its worker again and again waits at an empty page until the debugger is attached',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await extensionWithReconnectingPage(context)
    const run = await runOf(folder, {
      workerPath: 'worker.js',
      surface: { kind: 'page', path: 'panel.html' },
      surfaceUrl: `chrome-extension://${idOfPath(folder)}/panel.html`,
      seed: [],
    })
    // Act
    const { browser } = await launchRecording(context, chrome, run)
    // Assert
    const waitingUrl = `chrome-extension://${browser.extensionId}/manifest.json`
    assert.equal(browser.waitingSurfaceUrl, waitingUrl)
    assert.deepEqual(
      (await targetsOf(browser)).map(({ type, url }) => `${type} ${url}`),
      [`page ${waitingUrl}`],
    )
  },
)

// Value: protects=the popup of such an extension can be run too: it waits at a page without code while the worker is stopped, where it was refused before; fails_when=the launch opens the popup's own page and its worker never stays stopped; no_claim=js-debug attach
test(
  'real Chrome: a popup that connects to its worker again and again waits at an empty page too',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await extensionWithReconnectingPage(context)
    const run = await runOf(folder, {
      workerPath: 'worker.js',
      surface: { kind: 'popup', path: 'panel.html' },
      surfaceUrl: `chrome-extension://${idOfPath(folder)}/panel.html`,
      seed: [],
    })
    // Act
    const { browser } = await launchRecording(context, chrome, run)
    // Assert
    assert.deepEqual(
      (await targetsOf(browser))
        .filter(({ url }) => url.startsWith('chrome-extension://'))
        .map(({ type, url }) => `${type} ${url}`),
      [`page chrome-extension://${browser.extensionId}/manifest.json`],
    )
  },
)

/**
 * Attaches a debugger over the port of the run to the surface and to each worker that starts, and sends what js-debug sends in its order: it lets the worker go first and sets its stop, on the first line of worker.js, afterwards.
 *
 * Why it exists: the run's bridge holds a worker for exactly this client. Called by the tests of what a worker does first.
 * @returns The debugger's own connection, closed after the test.
 * @example const debug = await attachLikeJsDebug(context, browser)
 */
async function attachLikeJsDebug(
  context: TestContext,
  browser: OwnedExtensionBrowser,
): Promise<FlatCdpConnection> {
  const descriptor = await fetch(
    `http://127.0.0.1:${browser.port}/json/version`,
  )
  const { webSocketDebuggerUrl } = (await descriptor.json()) as {
    webSocketDebuggerUrl: string
  }
  const debug = await connectFlatCdp(webSocketDebuggerUrl, 10_000)
  context.after(() => debug.close())
  debug.on('Target.attachedToTarget', (params) => {
    const session = String(params.sessionId)
    void (async () => {
      void debug.request('Runtime.runIfWaitingForDebugger', {}, session)
      await delay(30)
      await debug.request('Debugger.enable', {}, session)
      await debug.request(
        'Debugger.setBreakpointByUrl',
        { lineNumber: 0, urlRegex: '.*/worker\\.js$' },
        session,
      )
      await debug.request('Runtime.runIfWaitingForDebugger', {}, session)
    })()
  })
  const { sessionId } = await debug.request('Target.attachToTarget', {
    targetId: browser.surfaceTargetId,
    flatten: true,
  })
  await debug.request(
    'Target.setAutoAttach',
    { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    String(sessionId),
  )
  return debug
}

/** Writes a small extension whose popup and worker each ask a server in their first statement. */
async function extensionThatAsks(
  context: TestContext,
  address: string,
): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-asking-extension-')),
  )
  context.after(() => removeTestFolder(folder))
  for (const [name, text] of Object.entries({
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Asks at once',
      version: '1.0',
      host_permissions: ['http://127.0.0.1/*'],
      action: { default_popup: 'popup.html' },
      background: { service_worker: 'worker.js' },
    }),
    'worker.js': `void fetch('${address}/worker')\n`,
    'popup.html': '<h1>Popup</h1><script src="popup.js"></script>\n',
    'popup.js': `void fetch('${address}/popup')\n`,
  }))
    await writeFile(join(folder, name), text)
  return folder
}

// Value: protects=the debugger's stops hold from a worker's first statement on: over the port of the run, a worker that starts waits until its debugger is set up, also when the debugger lets it go before that, as js-debug does; fails_when=the bridge passes that early message and the first statement runs past the stop; seam=a debugger of the test's own that sends what js-debug sends, in its order; no_claim=js-debug itself (tools/drive, extension-opening)
test(
  'real Chrome: a worker reached over the port of the run pauses at its first statement',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await extensionWithReconnectingPage(context)
    const run = await runOf(folder, {
      workerPath: 'worker.js',
      surface: { kind: 'page', path: 'panel.html' },
      surfaceUrl: `chrome-extension://${idOfPath(folder)}/panel.html`,
      seed: [],
    })
    const { browser } = await launchRecording(context, chrome, run)
    const debug = await attachLikeJsDebug(context, browser)
    const paused = new Promise<unknown>((resolve) => {
      debug.on('Debugger.paused', (params) => resolve(params.hitBreakpoints))
    })
    // Act
    await browser.startWorker(performance.now() + WORKER_LISTED_WAIT_MS)
    // Assert
    assert.equal(((await paused) as unknown[]).length, 1)
  },
)

// Value: protects=a learner reads the very first request of an extension, whoever sent it: the popup's in its first statement, and the worker's in its own while a debugger pauses it there; fails_when=the listening begins after the first statement ran, reads the worker's request as the popup's, or lets the worker run before its stop is set; seam=a server and a debugger of the test's own; no_claim=js-debug itself (tools/drive, extension-opening)
test(
  'real Chrome: the first requests of the popup and of its worker are both told, by their sender',
  { timeout: START_TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const server = createServer((_request, response) => response.end('{}'))
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    )
    context.after(() => server.close())
    const { port } = server.address() as AddressInfo
    const folder = await extensionThatAsks(context, `http://127.0.0.1:${port}`)
    const run = await runOf(folder, { workerPath: 'worker.js' })
    const { browser } = await launchRecording(context, chrome, run)
    const debug = await attachLikeJsDebug(context, browser)
    const requests = new ExtensionRequestRecorder({
      cdp: browser.cdp,
      extensionId: run.extensionId,
      surface: 'popup',
      surfaceSessionId: await browser.attachSurface(),
      maskers: [],
    })
    await requests.start()
    // Act
    const paused = new Promise<string | undefined>((resolve) => {
      debug.on('Debugger.paused', (_params, sessionId) => resolve(sessionId))
    })
    await browser.startWorker(performance.now() + WORKER_LISTED_WAIT_MS)
    const workerSession = await paused
    const atFirstStatement = await requests.readAtPause(Date.now())
    await debug.request('Debugger.resume', {}, workerSession)
    await openOwnSurface(browser)
    await waitUntil(async () => {
      await requests.readOperations()
      return (
        requests.operations?.[0]?.requests.filter(
          ({ state }) => state === 'answered',
        ).length === 2
      )
    }, 'both requests to be answered')
    // Assert
    assert.deepEqual(atFirstStatement.requests, [])
    assert.equal(atFirstStatement.settled, true)
    assert.deepEqual(
      requests.operations?.[0]?.requests
        .map(({ sentBy, path, status }) => [sentBy, path, status])
        .toSorted(),
      [
        ['service-worker', '/worker', 200],
        ['surface', '/popup', 200],
      ],
    )
  },
)

// Value: protects=the re-send of ServiceWorker.startWorker is safe: Codebook sends it again to a worker that may already run; fails_when=Chrome answers a start of a running worker by replacing the worker (a new target id) or stopping it; no_claim=a worker with a js-debug session attached; why_changed=Cycle 0155 task 2: a failed activation or listing also names every ServiceWorker event since the launch began and the browser's targets (the launch's dependencies are the product's parts, rebuilt to listen on its connection)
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
    const { browser, record } = await launchRecording(context, chrome, run)
    // A start of a version Chrome has not activated yet does nothing, so the start is timed only from an activated version.
    await assertWorkerActivated(browser, record)
    const start = await browser.startWorker(
      performance.now() + WORKER_LISTED_WAIT_MS,
    )
    // A timeout names what was seen, so a rare failure can be told apart afterwards.
    if (!start.listed)
      assert.fail(await describeWorkerNotListed(browser, start.sends, record))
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
      seed: extensionSeedCalls({ storage: { seeded: 'yes' } }),
    })
    const { browser } = await launch(context, chrome, run)
    const surfaceSession = await openOwnSurface(browser)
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
      seed: extensionSeedCalls({ storage: { seeded: 'yes' } }),
    })
    const { browser } = await launch(context, chrome, run)
    const surfaceSession = await openOwnSurface(browser)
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
