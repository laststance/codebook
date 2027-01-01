import { z } from 'zod'

import { apiServerRefusalTable } from './apiServerHelp'
import { chromeExtensionConfigSchema } from './chromeExtensionConfigSchemas'
import { chromeExtensionSaveHelp } from './chromeExtensionSaveHelp'
import {
  ACTIVE_TIMEOUT_MS,
  CHROME_EXTENSION_MIN_VERSION,
  CHROME_EXTENSION_PROFILE,
  CONTENT_SCRIPT_MINIMUM_API,
  EXTENSION_ACKNOWLEDGED_API_PERMISSIONS,
  EXTENSION_BUILD_ARGUMENT_LIMIT,
  EXTENSION_BUILD_OUTPUT_LINES,
  EXTENSION_BUNDLED_LINE_LIMIT_CHARS,
  EXTENSION_CLICK_ACTION,
  EXTENSION_CLICK_LIMIT,
  EXTENSION_CONTEXT_SOURCES_LIMIT,
  EXTENSION_GESTURE_API,
  EXTENSION_OBSERVE_BOUND_MS,
  EXTENSION_OBSERVE_READ_LIMIT_BYTES,
  EXTENSION_OBSERVE_SETTLE_MS,
  EXTENSION_OPENING_API,
  EXTENSION_OUTPUT_EVENT_LIMIT,
  EXTENSION_SEED_BOOKMARK_LIMIT,
  EXTENSION_SEED_CALL_LIMIT,
  EXTENSION_SEED_DEPTH_LIMIT,
  EXTENSION_SEED_SECRET_LIMIT,
  EXTENSION_SEED_STORAGE_KEY_LIMIT,
  EXTENSION_SEED_STORAGE_LIMIT_BYTES,
  EXTENSION_SERVER_API,
  EXTENSION_SERVER_CONTEXT,
  EXTENSION_SOURCE_MAP_LIMIT_BYTES,
  EXTENSION_STOP_LIMIT,
  EXTENSION_WAKE_BOUND_MS,
  EXTENSION_WORKER_IDLE_BOUND_MS,
  EXTENSION_WORKER_IDLE_QUIET_MS,
  EXTENSION_WORKER_INSTALL_BOUND_MS,
  EXTENSION_WORKER_PAUSE_HOLD_MS,
  MILLISECONDS_PER_SECOND,
  MIN_NODE_MAJOR_VERSION,
  MS_PER_MINUTE,
  NEXT_PACKAGE_DISCOVERY_APP_LIMIT,
  PAGE_REQUEST_FACT_LIMIT,
  PROJECT_BUILD_MINIMUM_API,
  PROJECT_BUILD_SILENCE_TIMEOUT_MS,
  PROJECT_BUILD_TIMEOUT_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SETUP_TIMEOUT_MS,
  WXT_BUILD_MINIMUM_API,
} from './constants'
import { ERROR_RECOVERY } from './errors'
import { PROJECT_BUILD_LIMIT_HELP } from './libraryBuildHelp'
import { MOVED_EXTENSION_STOP_HELP } from './movedStopHelp'
import { EXTENSION_PAGE_SIZE_HELP } from './pageSizeHelp'
import {
  CHROME_EXTENSION_EVENT_TYPES,
  chromeExtensionEventFieldNames,
} from './utils/chromeExtensionEventDetail'
import { CHROME_EXTENSION_RECOVERY } from './utils/chromeExtensionRecovery'

/** The prefix of every anchor of this help's refusal table. */
const HELP_URI = 'codebook://help/chrome-extension'

/** When each journaled `chrome-extension.*` event is written; one entry per type of the run's whitelist ({@link CHROME_EXTENSION_EVENT_TYPES}), which a test checks, so a new event cannot reach the journal without a line here. */
const CHROME_EXTENSION_EVENT_WHEN: Record<string, string> = {
  'chrome-extension.click':
    'each declared click or host-page reload that was dispatched',
  'chrome-extension.output': `console output of the page, content script or service worker, at most ${EXTENSION_OUTPUT_EVENT_LIMIT} per run`,
  'chrome-extension.server-ended':
    "the extension's own server ended by itself, with its exit code or signal; the run goes on without it",
  'chrome-extension.output-dropped':
    'once, with how many output lines the run dropped after its output limit',
  'chrome-extension.hit-outside':
    'a declared line ran in another operation than its stop names (operation 0 is the opening), or in the opening although its stop names no operation; Codebook let it run on and the stop stays set; once per stop and side',
  'chrome-extension.stop-replaced':
    'the editor or its debugger had moved declared stops off their lines; Codebook set them anew',
  'chrome-extension.repeat-hit':
    'a declared stop that was already captured ran again; it is resumed',
  'chrome-extension.surface-lost':
    'the popup, extension page or content-script host page closed or navigated away',
  'chrome-extension.context-mismatch':
    'a declared line paused in the other context than the stop declares; it is resumed',
  'chrome-extension.intervention':
    'Codebook stopped or started the service worker, let a declared line of the opening run on (resume-prepare-pause), let a pause run on that stood where the editor had moved a stop to (resume-moved-stop) or re-armed a stop after a worker restart',
  'chrome-extension.worker-start':
    'once per wake that started the service worker, with how many `ServiceWorker.startWorker` commands Codebook sent before the worker was listed or the wake bound passed',
  'chrome-extension.phase':
    'every phase transition of the preparation, so a slow or failed start shows where it stopped',
  'chrome-extension.dialog':
    'a JavaScript dialog opened on the surface: answered as the owning click declares, or refused (answer none); clickIndex names the owning click when there is one',
  'chrome-extension.debugger-error':
    'a failure inside the run’s own debugger or dialog handling that it reported instead of failing silently',
  'chrome-extension.view-unavailable':
    'the editor refused to place the Application view (for example a tab of a captured source the editor shows without a text editor); the run goes on without it, and chromeExtension.viewUnavailable gives the same reason',
}

/**
 * The journal events a chrome-extension run writes, generated from the run's whitelist ({@link CHROME_EXTENSION_EVENT_TYPES}): each type with the fields its row publishes and when it is written; the help lists them so a reader of `events/<cursor>` knows what it sees.
 */
export const CHROME_EXTENSION_HELP_EVENTS: readonly {
  type: string
  fields: string
  when: string
}[] = CHROME_EXTENSION_EVENT_TYPES.map((type) => ({
  type,
  fields: chromeExtensionEventFieldNames(type).join(', '),
  when: CHROME_EXTENSION_EVENT_WHEN[type] ?? '',
}))

/** What each code of the table says when it arises and the sentence the refusal carries; the recovery of each is {@link ERROR_RECOVERY}'s, so the table cannot drift from `codebook://help/errors`. `<…>` marks a value the refusal fills in. */
const CODE_FACTS: Record<string, { when: string; sentence: string }> = {
  CHROME_VERSION_UNSUPPORTED: {
    when: 'start (and codebook_status): Chrome is older than 149',
    sentence: `Chrome ${CHROME_EXTENSION_MIN_VERSION} or later is needed to load an unpacked extension; found <version>.`,
  },
  CHROME_COMMAND_UNAVAILABLE: {
    when: 'start: Chrome does not know an Extensions or ServiceWorker command',
    sentence:
      'This Chrome (<version>) does not offer the extension commands Codebook uses; set codebook.chromeExecutable to Google Chrome or Chrome for Testing 149 or later.',
  },
  MANIFEST_UNREADABLE: {
    when: 'start: manifest.json is missing or not valid JSON, names no version, or its key is not a public key',
    sentence:
      'The manifest.json could not be read. / The manifest.json names no version, and Chrome loads no extension without one. / The manifest key is not a valid public key.',
  },
  MANIFEST_NOT_V3: {
    when: 'start: manifest_version is not 3',
    sentence: 'The extension root needs a Manifest V3 manifest.json.',
  },
  MANIFEST_SURFACE_MISSING: {
    when: 'start: a popup surface without action.default_popup, a toolbar action without action in the manifest, a service-worker stop without background.service_worker, or a content-script surface whose manifest declares no content_scripts entry matching http://127.0.0.1/* or http://localhost/* on an ephemeral port (none is needed for a toolbar action without a stop in a content script)',
    sentence:
      'The manifest declares no popup. / The manifest declares no button in the toolbar (action). / The manifest declares no service worker. / The manifest declares no content script that matches a local loopback page (http://127.0.0.1/* or http://localhost/*) on an ephemeral port.',
  },
  INVALID_CONFIGURATION: {
    when: 'start: a path outside extensionRoot or the repository, an unknown key (such as inspections), a missing or long click title, duplicate input selectors, an action whose fields do not fit its kind, build without adapter project-build or that adapter without build, or a string book',
    sentence:
      '<field> must stay inside the extension root. (other causes name the field)',
  },
  SEED_INVALID: {
    when: 'start: a seed bookmark with both a url and children, a bookmark url that is not http or https, a $call that names no earlier call of seed.calls, or a seed over its count or size',
    sentence:
      'Seed node <path> has both a url and children. / Seed node <path> needs an http or https url.',
  },
  STOP_DUPLICATE: {
    when: 'start: two stops at the same path, line and context, whatever their afterClick, or one line of a file that the extension and its server both load, declared for both',
    sentence: 'Stops <a> and <b> are the same.',
  },
  STOP_FILE_NOT_LOADED: {
    when: 'start: a stop file the surface, matching content_scripts entry, or worker does not load statically, an unfollowed specifier form, an inline script, or a built file without a source map or with another text of the source than the file on disk (details.reason names which)',
    sentence:
      'Stop <n> is in a file the <context> does not load. / Stop <n> is in an inline script; declare it in a script file.',
  },
  BUNDLED_EXTENSION_UNSUPPORTED: {
    when: 'start: a stop file with a sourceMappingURL comment, or a stop line over the bundled-line limit',
    sentence:
      "Stop <n> is in a file a build wrote (<rule>), not in the project's own source. Declare the original source file with the project-build adapter, which finds it through the build's source maps.",
  },
  EXTENSION_BUILD_UNSUPPORTED: {
    when: `start (wxt-build, project-build): no WXT config, WXT not installed, a tracked .wxt folder, a build.script package.json does not declare, a build.folder or a stop outside the repository, a stop in node_modules, or no external Node ${MIN_NODE_MAJOR_VERSION} or later; details.reason names which; nothing started`,
    sentence:
      'extensionRoot holds no wxt.config.ts, .mts, .js or .mjs. / The package.json of extensionRoot declares no script "<name>"; its scripts are <list>.',
  },
  EXTENSION_BUILD_FAILED: {
    when: `start (wxt-build, project-build): the build ended with an error, took over ${PROJECT_BUILD_TIMEOUT_MS / MS_PER_MINUTE} minutes or wrote nothing for ${PROJECT_BUILD_SILENCE_TIMEOUT_MS / MS_PER_MINUTE}, changed a tracked file, left no manifest.json, or its tracked-file check could not be confirmed; details.reason names which; Chrome did not start`,
    sentence:
      'The build script <name> ended with an error. Last output lines: <masked lines> / The WXT build changed the tracked file <path>; Codebook did not restore it.',
  },
  PERMISSIONS_NEED_ACKNOWLEDGEMENT: {
    when: 'start: the manifest declares permissions that reach outside the test profile and acknowledgedPermissions does not list exactly those entries',
    sentence:
      'The manifest declares permissions that reach outside the test profile: <list>. Pass them in acknowledgedPermissions after telling the learner.',
  },
  EXTENSION_LINK_OUTSIDE: {
    when: 'start: a link inside the extension folder leaves the repository',
    sentence:
      'The extension folder holds a link outside the repository: <link>.',
  },
  EXTENSION_LOAD_FAILED: {
    when: 'start: Chrome rejected the unpacked extension (manifest field errors, missing files, policy)',
    sentence: "Chrome did not load the extension: <Chrome's message>.",
  },
  EXTENSION_ID_MISMATCH: {
    when: 'start: Chrome loaded the extension under another id than the one computed from its folder',
    sentence: 'Chrome loaded the extension under another id than expected.',
  },
  SEED_NOT_APPLIED: {
    when: "start: Chrome refused a seed call, the extension's page has no such API, or the learner closed the box for a value of seed.secrets",
    sentence:
      "The seed was not applied: Chrome refused seed.calls[<n>] (<method>): <Chrome's reason>. / The seed was not applied: seed.bookmarks (<method>) is not there in the extension's page.",
  },
  SOURCE_CHANGED: {
    when: 'run: a pinned source file changed on disk or in an open editor after the run started',
    sentence: '<file> changed after the run started.',
  },
  SERVICE_WORKER_NOT_ATTACHED: {
    when: 'start, or a click: the worker did not start and attach in time; details.workerStartSends counts the start commands sent and details.wakeBoundMs is the wake bound in milliseconds',
    sentence:
      "The extension's service worker did not start while <surface> was open.",
  },
  SERVICE_WORKER_LOST: {
    when: 'run: the service worker ended while paused, or the hidden worker helper closed or left the extension after ready',
    sentence:
      "The extension's service worker stopped while it was paused. / The extension's service worker helper closed or left the extension.",
  },
  SERVICE_WORKER_RESTARTED: {
    when: 'click: the worker restarted during a click',
    sentence: "The extension's service worker restarted during a click.",
  },
  STOP_NOT_BOUND: {
    when: 'start, or after a worker restart: a stop could not be set in its context',
    sentence: 'Stop <n> could not be set in the <context>.',
  },
  RUN_PAUSED: {
    when: 'codebook_action: a declared stop is paused',
    sentence: 'A stop is paused; continue it before the next click.',
  },
  ACTION_IN_PROGRESS: {
    when: 'codebook_action: another click is still in progress',
    sentence: 'A click is still in progress.',
  },
  SELECTOR_NOT_FOUND: {
    when: 'codebook_action: no element matches the click selector; nothing was consumed',
    sentence: 'No element matches <selector> in the extension surface.',
  },
  NO_MORE_ACTIONS: {
    when: 'codebook_action: every declared click was performed',
    sentence: 'Every declared click was performed.',
  },
  INPUT_PARTIAL: {
    when: 'click: a failure after an input was typed, or a lost answer after one; a text that the app only changed is none (valueNotes), but for an input that reads as a password or a code, which has to hold it as it was typed; a drag that the page met half way (details.reason, section gestures); or an action that was refused only after the page of the run was brought to the front for it (limits)',
    sentence:
      'Input <i> of click <n> failed after earlier inputs were typed; the extension may have reacted.',
  },
  CLICK_OUTCOME_UNKNOWN: {
    when: 'any action: the answer was lost or timed out after its first input, or Page.reload, was sent',
    sentence:
      "The click's outcome is unknown; the extension may have reacted. / The reload's outcome is unknown; the extension may have reacted. (a right click, a drag and a press of the toolbar button are named so)",
  },
  OBSERVATION_UNAVAILABLE: {
    when: 'run: the observed result could not be read; the run is completed and claimable is false',
    sentence: 'The result could not be read: <cause>.',
  },
  BROWSER_LOST: {
    when: 'run: the test browser stopped unexpectedly',
    sentence: "The extension's browser stopped unexpectedly.",
  },
  SURFACE_LOST: {
    when: 'run: the popup, extension page, or content-script host page closed or navigated away',
    sentence:
      'The extension surface closed or left the extension. / The content script host page closed or navigated away.',
  },
  POPUP_NOT_OPENED: {
    when: 'start: the extension action opened no popup within five seconds, or another one than the declared, as an extension that sets its popup by the page in front does',
    sentence:
      "The extension's action opened no popup with the seeded state. / The extension opens <popup> here, and this run is about <popup>. / The extension has set no popup for its action here.",
  },
  SURFACE_NOT_ATTACHED: {
    when: 'start: the debugger found no surface to attach to within five seconds, or the surface closed before attachment completed',
    sentence:
      'The debugger could not attach to the extension <surface>. / The debugger could not attach to the content script host page.',
  },
  DIALOG_UNDECLARED: {
    when: 'click: a click opened a JavaScript dialog without a declared dialog answer',
    sentence:
      'Click <n> opened a <type> dialog; declare dialog: accept or dismiss for it.',
  },
}

/** The existing codes this profile answers beside its own, with what each means for an extension run (their recovery text in `codebook://help/errors` is shared with the other profiles; {@link EXTENSION_RECOVERY} replaces it here where it speaks of another one's run). */
const SHARED_CODES = [
  {
    code: 'INPUT_NOT_ACCEPTED',
    when: 'codebook_action: a right click, a drag, a press of the toolbar button, a text, a choice or a key could not be sent as declared; details.reason names why where there is one',
    inThisProfile:
      'Nothing was sent and the run is still ready. The reasons of a right click, a drag and the toolbar button stand in section gestures (gestures.refusals).',
  },
  {
    code: 'LEARNER_PAUSED',
    when: 'codebook_action or codebook_continue: the learner paused the extension, set a breakpoint or enabled an exception pause in the native debugger',
    inThisProfile:
      'Codebook never resumes a learner pause: ask the learner to continue in the debugger, then read the run resource.',
  },
  {
    code: 'PAUSE_HOLD_EXPIRED',
    when: 'run: a declared stop was held longer than its limit (300 s for a page stop, 280 s for a service-worker stop)',
    inThisProfile:
      "Codebook ended the run without resuming the paused code and closed its browser; whether the click changed the extension's data is unknown. Start one new run only if the learner asks, and continue each stop within the hold.",
  },
  {
    code: 'SOURCE_CHANGED',
    when: 'run: a source file of the extension changed after the run started',
    inThisProfile:
      'The run ends and no resume is sent; earlier observations and their captured source stay readable. Ask the learner to save or revert the file the message names, then start a new run; never retry the click by itself.',
  },
  {
    code: 'IDEMPOTENCY_CONFLICT',
    when: 'codebook_action or codebook_start: a key used again with other arguments',
    inThisProfile:
      'Send the original arguments with that key, or a new key for a new click; the same key with the same arguments returns the original receipt.',
  },
  {
    code: 'BUSY',
    when: 'codebook_start: another run is active, or the action is not extension-click',
    inThisProfile:
      'A completed or failed extension run is released at once and does not make a new start busy.',
  },
  {
    code: 'STALE_PAUSE',
    when: 'codebook_continue: the arguments name a pause that is no longer open (for example from a replaced worker)',
    inThisProfile:
      'Read the run resource and copy continueArguments from one entry of chromeExtension.pauses.',
  },
  {
    code: 'NO_PAUSE',
    when: 'codebook_continue: nothing is paused at a declared stop',
    inThisProfile:
      'Read the run resource; continue only a pause it lists in chromeExtension.pauses.',
  },
  {
    code: 'RUN_NOT_READY',
    when: 'codebook_action: the run is not ready (still preparing, failed or released)',
    inThisProfile:
      'Read the run resource until chromeExtension.phase is ready; the click-sending advice for other profiles does not apply.',
  },
] as const

/** The recoveries of shared codes that an extension run words itself, because the shared ones speak of a server or of another profile's run. */
const EXTENSION_RECOVERY: Partial<
  Record<(typeof SHARED_CODES)[number]['code'], string>
> = {
  INPUT_NOT_ACCEPTED:
    'Follow the recovery of the answer itself: some reasons pass, and the same action can be tried once more with a new key; for the others correct the declaration and start one new run. Side effects: none. See codebook://help/chrome-extension#gestures.',
  LEARNER_PAUSED: CHROME_EXTENSION_RECOVERY.learnerPaused,
  PAUSE_HOLD_EXPIRED: CHROME_EXTENSION_RECOVERY.anyPauseHoldExpired,
  SOURCE_CHANGED: CHROME_EXTENSION_RECOVERY.sourceChanged,
}

/** The three extension source files of the worked example, line by line; the stops of its configuration are found by their marker comment, so the line numbers cannot drift from the listing. */
const WORKED_EXAMPLE_FILES = {
  'manifest.json': [
    '{',
    '  "manifest_version": 3,',
    '  "name": "Ping demo",',
    '  "version": "1.0.0",',
    '  "permissions": ["storage"],',
    '  "action": { "default_popup": "popup.html" },',
    '  "background": { "service_worker": "background.js" }',
    '}',
  ],
  'popup.html': [
    '<!doctype html>',
    '<button id="ping">Ping</button>',
    '<p id="status">idle</p>',
    '<script src="popup.js"></script>',
  ],
  'popup.js': [
    "document.getElementById('ping').addEventListener('click', async () => {",
    "  const reply = await chrome.runtime.sendMessage({ type: 'ping' }) // STOP page",
    "  document.getElementById('status').textContent = reply.answer",
    '})',
  ],
  'background.js': [
    'chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {',
    "  if (message.type !== 'ping') return",
    "  const answer = 'pong' // STOP worker",
    '  chrome.storage.local.set({ lastAnswer: answer })',
    '  sendResponse({ answer })',
    '  return true',
    '})',
  ],
} as const

/**
 * Finds the 1-based line of a marker comment in one worked-example file.
 * @param file - The example file's name.
 * @param marker - The marker comment at the end of the stop's line.
 * @returns The line number a stop declares.
 * @example markedLine('popup.js', 'STOP page') // => 2
 */
function markedLine(
  file: keyof typeof WORKED_EXAMPLE_FILES,
  marker: string,
): number {
  return (
    WORKED_EXAMPLE_FILES[file].findIndex((line) => line.includes(marker)) + 1
  )
}

/** The book selection every sample shares: values that come from another answer are written as placeholders naming that answer; a test replaces them before it parses a sample with {@link chromeExtensionConfigSchema}. */
const SAMPLE_BOOK = {
  bookId: '<bookId from codebook_publish_book>',
  revision: '<revision from codebook_publish_book>',
  nodeId: '<id of the published node that cites the extension files>',
  anchorIndex: 0,
}

/**
 * Builds a start of the chrome-extension profile around a declaration.
 * @param configuration - The declaration's fields after `version`, `adapter` and `book`.
 * @returns The `codebook_start` arguments with placeholders for what another answer gives.
 * @example sampleStart({ extensionRoot: 'extension' }).profile // => 'chrome-extension'
 */
function sampleStart(configuration: Record<string, unknown>) {
  return {
    instanceId: '<instanceId from codebook_status>',
    profile: CHROME_EXTENSION_PROFILE,
    key: '<a new key for this start>',
    configuration: {
      version: 1,
      adapter: 'chrome-mv3-unpacked',
      book: SAMPLE_BOOK,
      ...configuration,
    },
  }
}

/** The smallest valid declaration : a popup, one titled click, one page stop and the popup observation. */
const QUICK_START_EXAMPLE = sampleStart({
  extensionRoot: '<folder holding manifest.json, from codebook_sources>',
  surface: { kind: 'popup' },
  clicks: [{ title: 'Press the main button', selector: '#main-button' }],
  stops: [
    {
      path: '<popup script, relative to extensionRoot>',
      line: 12,
      context: 'page',
    },
  ],
  observe: { kind: 'popup' },
})

/** The declaration of the worked example: the popup button sends a message, the worker answers; one stop in each context, the worker's stored answer observed. */
const WORKED_EXAMPLE_CONFIGURATION = sampleStart({
  extensionRoot: 'ping-extension',
  surface: { kind: 'popup' },
  clicks: [{ title: 'Press Ping', selector: '#ping' }],
  stops: [
    {
      path: 'popup.js',
      line: markedLine('popup.js', 'STOP page'),
      context: 'page',
    },
    {
      path: 'background.js',
      line: markedLine('background.js', 'STOP worker'),
      context: 'service-worker',
    },
  ],
  observe: { kind: 'text', selector: '#status' },
})

/** The declaration of the `wxt-build` sample (a WXT project below the repository root): one click in the popup, a stop in a source file the popup loads, and a storage value as the result. Every path, selector and key is a placeholder. */
const WXT_BUILD_SAMPLE = sampleStart({
  adapter: 'wxt-build',
  extensionRoot: '<folder that holds wxt.config.ts>',
  surface: { kind: 'popup' },
  clicks: [
    {
      title: '<what the click does>',
      selector: '<a selector from the popup source>',
    },
  ],
  stops: [
    {
      path: '<a source file the popup loads, relative to extensionRoot>',
      line: 12,
      context: 'page',
    },
  ],
  observe: { kind: 'storage', key: '<a key the click writes>' },
})

/** The `wxt-build` section of the help (API 1.32): when to use the adapter, its shape, the build step and what it writes, the visible `building` phase, the stop rules on the build, `contextSources`, what is not included and the API gate. The refusal codes it names are in the code table. */
const WXT_BUILD_HELP = {
  when: 'The extension is a WXT project: the folder holds wxt.config.ts (or .mts, .js, .mjs) and no manifest.json in its source. codebook_status lists such folders as wxtProjects with the installed WXT version; use chrome-mv3-unpacked for a folder that holds a manifest.json.',
  shape: [
    'configuration.adapter is "wxt-build"; the rest of the declaration is the same as for chrome-mv3-unpacked (version 1, book, surface, clicks, seed, observe).',
    'extensionRoot is the WXT project folder (the one with the WXT config), relative to the repository root.',
    'surface names a page of the built extension as its manifest lists it: popup, a page path such as options.html (with its view when it has several: options.html#/general), or content-script (with optional repository-relative pagePath) for manifest content_scripts on a loopback host page.',
    "Each stop path is a source file relative to extensionRoot (for example src/entrypoints/content.ts, entrypoints/content.ts in a project without srcDir, or ../shared/src/api.ts for a package of the same repository), never a file inside node_modules; the stop pauses in that source through the build's source maps, with the values in the native Variables.",
    'context is page, content-script or service-worker (since API 1.57; content-script requires surface.kind "content-script").',
  ],
  build: [
    `Codebook builds the project with the project's own WXT, whatever its version, through its build API, in development mode with source maps and no minification. It never runs the project's own build script and never edits wxt.config.*. The build does run the project's own code: WXT loads wxt.config.* and the modules and Vite plugins it imports, in the external Node, before Chrome starts.`,
    "The build is written to the run's private folder beside the test Chrome profile, which is removed when the run ends, so no .output folder appears in the repository.",
    'WXT regenerates its own ignored .wxt folder inside the project, as any WXT build does. A tracked file under extensionRoot that the build changed is reported, never restored (EXTENSION_BUILD_FAILED with reason tracked-file-changed; do not retry, tell the learner). A tracked .wxt folder is refused before the build.',
    `The build needs an external Node ${MIN_NODE_MAJOR_VERSION} or later (the setting codebook.nodeExecutable); codebook_status reports it beside wxtProjects (the folders of the WXT configs Git tracks, at any depth, at most ${NEXT_PACKAGE_DISCOVERY_APP_LIMIT}, nearest to the root first; wxtProjectsNote says when the list is incomplete, and a project that is not listed can still be named as extensionRoot). Codebook never installs packages: a project without installed dependencies is refused with wxt-not-installed.`,
    `The build ${PROJECT_BUILD_LIMIT_HELP}, and when it fails the last ${EXTENSION_BUILD_OUTPUT_LINES} output lines (masked) are quoted. The time a run has until it is ready (${REPOSITORY_SETUP_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s) starts after the build.`,
  ],
  phase:
    'While WXT builds, the run resource reads chromeExtension.phase building and the status bar reads Building the extension (WXT <version>)…; a start still building after 40 s answers that phase, so read the run resource until it is ready. Once built, the start answer and the run resource carry build { tool: "wxt", version, durationMs }.',
  stopRules: [
    "The stop rules of this help apply unchanged to the build folder: a page stop must be in a file the surface page loads with a static <script src> (or that file loads with a static import), a content-script stop in a project source mapped by a matching manifest content_scripts[].js chunk, and a service-worker stop in the manifest's background.service_worker file or a file it loads statically. A source reached only through a dynamic import() is refused with STOP_FILE_NOT_LOADED naming that form.",
    `A stop matches when a loaded chunk's source map (a flat version 3 map of at most ${EXTENSION_SOURCE_MAP_LIMIT_BYTES / (1024 * 1024)} MiB) lists the source and its sourcesContent equals the file on disk; otherwise the stop is refused with STOP_FILE_NOT_LOADED and no Chrome starts.`,
    'A stop on top-level code of a popup, a page or the service worker belongs to the opening (afterClick 0, section stopRules); a content script has no opening, and its top-level code runs in a reload action.',
  ],
  contextSources: `A STOP_FILE_NOT_LOADED refusal of a wxt-build run carries details.contextSources: up to ${EXTENSION_CONTEXT_SOURCES_LIMIT} project sources (relative to extensionRoot, the form a stop path takes; sorted) that the stop's context does load. Choose a stop path from it, or a file that context reaches statically; the sentence says how many sources there are.`,
  notIncluded:
    'Content scripts with world "MAIN" or all_frames: true are not supported in this version. WXT\'s dev server and Firefox builds are not used; for a WXT project that must build with its own script, use project-build.',
  apiGate: `The adapter needs MCP API ${WXT_BUILD_MINIMUM_API} or later (codebook_status apiVersion); an older Codebook refuses the adapter value as INVALID_CONFIGURATION. A content-script run needs MCP API ${CONTENT_SCRIPT_MINIMUM_API} or later.`,
  sample: WXT_BUILD_SAMPLE,
} as const

/** The declaration of the `project-build` sample; every path, selector, script and folder is a placeholder. */
const PROJECT_BUILD_SAMPLE = sampleStart({
  adapter: 'project-build',
  extensionRoot: "<folder of the project's package.json>",
  build: {
    folder: '<the folder the build writes, with its manifest.json>',
    script: '<the build script of that package.json>',
    arguments: ['--sourcemap'],
  },
  surface: { kind: 'popup' },
  clicks: [
    { title: '<what the action does>', selector: '<a selector of the popup>' },
  ],
  stops: [
    {
      path: '<a source file the popup loads, relative to extensionRoot>',
      line: 12,
      context: 'page',
    },
  ],
  observe: { kind: 'popup' },
})

/** The `project-build` section of the help: an extension that any bundler builds, with the project's own script. The refusal codes it names are in the code table. */
const PROJECT_BUILD_HELP = {
  when: 'Chrome loads what a build of the project wrote, whatever does it (Vite, CRXJS, Plasmo, webpack, esbuild, Rollup, tsc or a script of its own). For a WXT project, wxt-build does the same without a declared script or folder.',
  shape: [
    'configuration.adapter is "project-build"; the rest of the declaration is the same as for chrome-mv3-unpacked.',
    "extensionRoot is the folder of the project's package.json, relative to the repository root.",
    'build.folder is the folder Chrome loads, relative to extensionRoot: the one the build writes its manifest.json into (dist, build, build/chrome-mv3-prod, or "." when the build writes beside the sources).',
    `build.script names a script of that package.json; build.arguments (up to ${EXTENSION_BUILD_ARGUMENT_LIMIT}) are handed to it. Read both from the project, and tell the learner that its code runs. Leave script out to load the folder as the last build left it.`,
    'Each stop path is an original source file relative to extensionRoot, anywhere in the repository except node_modules (../shared/src/api.ts for a package of a workspace).',
  ],
  build: [
    `The script runs in extensionRoot through node --run, with its pre and post scripts, so the external Node must be ${MIN_NODE_MAJOR_VERSION} or later (the setting codebook.nodeExecutable); no package manager starts and Codebook never installs packages. The script gets the variables npm run would give it (npm_package_version and the like) and no CI.`,
    `The build writes where the project's own build writes. A file Git tracks that it changed is reported, never restored (tracked-file-changed). The build ${PROJECT_BUILD_LIMIT_HELP}; when it fails, the last ${EXTENSION_BUILD_OUTPUT_LINES} output lines (masked) are quoted. A script that watches never ends: choose the one that builds once.`,
    'While it builds, chromeExtension.phase reads building and the status bar names the script; afterwards the start answer and the run resource carry build { tool: "project", folder, script, durationMs }.',
  ],
  sourceMaps: [
    'Codebook finds an original file through the source maps of the files Chrome loads, whatever wrote them: a .map file beside the script or a map inside it, with the source texts in it (sourcesContent).',
    'A build that writes no maps is refused with STOP_FILE_NOT_LOADED (reason no-map). Switch them on: --sourcemap for Vite, Rollup and esbuild, --devtool source-map for webpack and Rspack, --source-maps for Plasmo, sourceMap with inlineSources in tsconfig.json for tsc, or the option in the configuration of the bundler.',
    'Minified code can pause at a neighbouring line or show renamed variables. Prefer a development build, or switch minification off (--minify false for Vite, --mode development for webpack).',
  ],
  contextSources: `A STOP_FILE_NOT_LOADED refusal carries details.contextSources: up to ${EXTENSION_CONTEXT_SOURCES_LIMIT} sources the stop's context does load, in the form a stop path takes.`,
  notIncluded:
    'A source only a dynamic import() of a page reaches is refused with that reason, except the loader a bundler puts before a content script.',
  apiGate: `The adapter needs MCP API ${PROJECT_BUILD_MINIMUM_API} or later (codebook_status apiVersion).`,
  sample: PROJECT_BUILD_SAMPLE,
} as const

/** Minimal schema-valid declaration for a `content-script` surface (API 1.57). */
const CONTENT_SCRIPT_SAMPLE = sampleStart({
  extensionRoot: '<folder holding manifest.json, from codebook_sources>',
  surface: { kind: 'content-script' },
  clicks: [{ title: 'Reload host page', kind: 'reload' }],
  stops: [
    {
      path: '<content script file, relative to extensionRoot>',
      line: 12,
      context: 'content-script',
    },
  ],
  observe: { kind: 'text', selector: '#status' },
})

/** The `content-script` surface section of the help (API 1.57): loopback host page, reload trigger, open Shadow DOM, dual-attach service worker, permission acknowledgement, limits and history format 3. */
const CONTENT_SCRIPT_HELP = {
  when: `Use surface { kind: "content-script" } (with optional repository-relative pagePath ending in .html) when the question is about a Manifest V3 extension's content_scripts (with any adapter), or about its button in the toolbar pressed over a page of a site (section gestures, toolbar; no content script is needed for that). The host page is a local one: a content script whose patterns match only a website cannot run here, so explain it from source or through the part another surface reaches. Needs MCP API ${CONTENT_SCRIPT_MINIMUM_API} or later.`,
  hostPage: [
    'Codebook serves a local loopback host page on an ephemeral port (http://127.0.0.1:<port>/index.html by default, falling back to http://localhost:<port>/... with an IPv6 loopback forwarder when only localhost matches).',
    'Omit pagePath to serve Codebook’s built-in minimal zero-script HTML page; pass a repository-relative .html pagePath to serve that pinned HTML file and confined sibling assets without dotfiles or symlink escapes.',
    'Chrome MV3 match patterns (matches, exclude_matches, include_globs, exclude_globs, and explicit port constraints) decide which content_scripts entries inject; entries with empty js (CSS-only) stay valid in the manifest while not acting as stop entry points.',
    'Content scripts with world "MAIN" or all_frames: true are refused before launch so every captured pause belongs unambiguously to the top-frame isolated-world content script.',
  ],
  actionsAndObservation: [
    'clicks accepts every action of a page surface and, only here, host-page reloads ({ title, kind: "reload", dialog? } without selector or inputs) so entry-time document_idle / document_end / document_start content scripts can be paused deterministically.',
    'On a content-script surface, pointer selectors, inputs and observe { kind: "text" } traverse both the light DOM and open shadow roots (attachShadow({ mode: "open" }), such as WXT createShadowRootUi) and require one unique matching element. Each selector runs inside one root at a time, so target the inner control directly (for example "#save" or "button[data-action=save]") rather than writing a descendant selector crossing a shadow host boundary (such as "my-wxt-ui button").',
    'observe { kind: "popup" } is unavailable on a content-script surface; use text or storage. Storage observation reads chrome.storage.local through an extension-origin helper session without leaving the loopback host page.',
  ],
  serviceWorker:
    'When stops include both content-script and service-worker (or service-worker alone on a content-script surface), Codebook opens a background extension-origin manifest.json helper tab and attaches a second debugger session so Chrome auto-attaches the cross-origin service worker. Content-script-only runs skip service-worker debugger attachment even when the manifest declares background.service_worker.',
  permissions:
    'Manifest content_scripts[].matches patterns reaching all hosts (<all_urls>, *), file:///*, or private-network hosts count alongside host_permissions for acknowledgedPermissions (including CSS-only entries).',
  replay:
    'A content-script run saves as an Extension replay that keeps the frames of each document apart, so a frame from before a reload never stands at a stop after it. Its page is a website of its own, so the run tells no requests.',
  sample: CONTENT_SCRIPT_SAMPLE,
} as const

/** The `gestures` section of the help: a right click, a drag and the extension's button in the toolbar, what Codebook tells of them and why it refuses one. */
const GESTURES_HELP = {
  apiGate: `The kinds contextmenu, drag and toolbar need MCP API ${EXTENSION_GESTURE_API} or later (codebook_status apiVersion).`,
  contextmenu:
    '{ kind: "contextmenu", selector }: the right button, pressed and let go in the middle of the element. The page hears mousedown, contextmenu and mouseup, on macOS in this order; another system may send contextmenu after the release. It is for a menu that the page itself draws; the menu of the browser, with entries of chrome.contextMenus, is not on the page and cannot be chosen.',
  drag: [
    '{ kind: "drag", selector, to }: takes hold of the middle of selector and lets it go on the middle of to. Both have to be on the screen at once, reached by the pointer, and not at one place.',
    'The page decides the way. Where it lets the browser drag (draggable, dragstart), it gets dragenter, dragover and drop with its own data, and no mouseup, as by hand. Where it follows the pointer itself, or prevents dragstart, it gets pointermove and pointerup. A stop can stand in any of these handlers; after one in drop the page gets its dragend with dropEffect none, and valueNotes says so.',
    'A list that makes room while an entry is dragged over it moves the target away: the drag is let go at the place all the same, as by hand, and valueNotes says so.',
    'A page that draws its list anew meanwhile puts another element in the place of the target: where the selector of to names one element again and that stands at the place, the drag is let go on it, and valueNotes says so.',
    'Between two inputs Codebook waits until no stop is open in any part of the run, so a stop shows the state of that moment.',
  ],
  toolbar: [
    '{ kind: "toolbar" }: presses the button of the extension in the toolbar once, over the page of this run, for an extension without a popup that listens to chrome.action.onClicked. surface { kind: "content-script", pagePath? } opens a page of this computer for it, and needs no content script in the manifest then; surface { kind: "page", path } is for a button that works with a page of the extension. Where the button opens a popup, choose surface popup without this action: Codebook opens it by the button at the start. An extension that takes the popup of its manifest away as it runs (chrome.action.setPopup) is pressed like one without.',
    'The press grants activeTab for that page, as by hand: chrome.scripting.insertCSS and executeScript of the worker reach it, the picture shows what they changed, and observe { kind: "text" } reads it. Into a page of the extension itself Chrome lets neither, so a button that changes the page in front needs surface content-script. A stop in the worker can stand before and after such a call. Codebook sets no stop in code that executeScript brings into the page: a stop in one of its files is refused at the start (MANIFEST_SURFACE_MISSING or STOP_FILE_NOT_LOADED) unless a content_scripts entry that matches the page lists that file too, and a line of its func runs in the page, so a stop there is not reached in the worker. Explain that code from source.',
    "The answer says that the button was pressed, and not that onClicked ran: only a stop in the listener, or the result, shows that. Put a service-worker stop with that operation's afterClick into it. An extension that switches its button on by rules (chrome.declarativeContent) cannot be asked whether it is on: it is pressed, and valueNotes says that the press may have reached nothing.",
    "When another tab stands in front of the run's page, that page is brought forward first; the extension can hear that, so a refusal after it ends the run (INPUT_PARTIAL).",
    'The run stays with its own page: a tab that the extension opens then is named in valueNotes and not followed. On a content-script surface no requests are told, as for every action there.',
  ],
  notes:
    'valueNotes of the answer and of the run resource also says what the page did not get of a gesture: no contextmenu, a drag that took hold of another element (something came over the declared one, or it moved away), no drop because the page did not accept it, no dragend that anybody saw after a drop, a drop on another element, or an action that did not end because the popup closed or the run stopped. What a frame of the page gets, Codebook cannot see, and says so. Tell the learner that sentence; an action that did not end is not performed (procedure.clicksPerformed).',
  refusals: {
    code: 'INPUT_NOT_ACCEPTED with details.reason: nothing was sent and the run stays ready. A missing or repeated element is SELECTOR_NOT_FOUND.',
    reasons: {
      'element-obscured, element-has-no-size, element-detached':
        'the pointer does not reach the element that the message names',
      'not-seen-at-once':
        'the two ends of a drag do not fit on the screen together; the message names both places',
      'same-place': 'both ends of a drag have their middle at one place',
      'button-disabled': 'the extension switched its button off for this page',
      'opens-popup, opens-side-panel':
        'a press opens a popup, that of the manifest or one that the extension set, or its side panel, and does not reach onClicked',
      'tab-not-found, state-not-read':
        "the tab of the run's page was not found, or the extension did not answer for its button: try once more with a new key",
    },
  },
  halfWay: {
    code: 'INPUT_PARTIAL with details.reason: the page got a part, and the run has ended without another input.',
    reasons: {
      'drag-target-gone':
        'the page took the target away while it was dragged over, and no single element of the same selector stands at the place',
      'drag-data-missing':
        'the page began a drag of the browser, which did not hand over what is dragged',
      'drag-began-late':
        'a drag of the browser began only while Codebook already moved the pointer alone',
    },
  },
  notIncluded:
    'A long press before a drag, a drag between windows or into another page, files dropped from the computer, touch, and a drag by keyboard.',
} as const

/** The declaration of a run with the extension's own server; every path, port, selector and key is a placeholder. */
const EXTENSION_SERVER_SAMPLE = sampleStart({
  extensionRoot: '<folder holding manifest.json, from codebook_sources>',
  surface: { kind: 'popup' },
  clicks: [{ title: '<what the action does>', selector: '#main-button' }],
  seed: { secrets: ['<a storage key whose value only the learner knows>'] },
  apiServer: {
    packageRoot:
      '<folder in which the server is started, relative to the repository>',
    entry: '<the file that its start script runs, relative to that folder>.js',
    port: 4100,
  },
  stops: [
    {
      path: '<popup or worker file, relative to extensionRoot>',
      line: 12,
      context: 'page',
      afterClick: 1,
    },
    {
      path: '<file of the server, relative to the repository>',
      line: 34,
      context: EXTENSION_SERVER_CONTEXT,
      afterClick: 1,
    },
  ],
  observe: { kind: 'popup' },
})

/** The refusals of a page run's server that an extension run words the same. */
const EXTENSION_SERVER_REFUSALS: ReturnType<typeof apiServerRefusalTable> =
  apiServerRefusalTable((code) => `${HELP_URI}#api-server-${code}`)

/** The `apiServer` section of the help: the extension with its own server in one run. */
const EXTENSION_SERVER_HELP = {
  when: `The extension talks to a Node server whose code is in the same repository, and the question goes as far as what that server does. Needs MCP API ${EXTENSION_SERVER_API} or later; popup and page surfaces only.`,
  shape: [
    'apiServer { packageRoot, entry, loader?, port }: the folder in which the server is started ("." for the repository itself), the file its own start script runs, tsx (the default for a TypeScript entry), ts-node or node, and the port its own code listens on. Read all of them from the project (nodemon src/index.ts runs a TypeScript entry through ts-node, which is supported for CommonJS entries). Codebook sets no variable: what the code of the server loads by itself, such as an .env file through dotenv, is there, and it needs its database as always.',
    "A stop in it has context api-server and a path relative to the repository, not to extensionRoot; it takes afterClick like every stop. The other stops stay relative to extensionRoot. An apiServer without a stop in it is fine: the extension's own parts then work as they do for the learner.",
    'The address that the extension calls has to be that port on this computer: when it calls a deployed server, find the setting that points it at the local one, or say that the server side is explained from source.',
    'What the server runs as it starts, before anything of the extension is there, does not pause, and neither does code of a worker thread or a child process: explain it from source.',
    'A line of a file that both the extension and the server load can be a stop of one of them per run (STOP_DUPLICATE otherwise); the other side runs over it.',
  ],
  order:
    "Codebook checks the server's folder, entry, port and stops before a build, starts it before the test Chrome (phase starting-server), sets its stops, and waits until it listens. A stop of a route pauses the server alone: the popup still shows the state in which it waits.",
  atAStop:
    'pauses[].servesRequest.sentence says which request of the extension the server is answering, by the method and the address that the server itself reports, or why none can be named (several alike, one that the extension was not seen to send, one that was answered before while another waits, a question of the browser before a request, or code that runs for no request). Tell the learner that sentence; never tie a stop of the server to a click by its time alone.',
  end: [
    'codebook_stop, or a failure that Codebook meets, ends the server before anything lets go of it, so a route that stands at a pause does not run on: what stands behind its line (a write to a database) did not happen. When the learner ends the debug session of the server themselves, or the editor is closed by force, the route does run on.',
    'When the server ends by itself the run goes on: chromeExtension.apiServer then holds exit with its exit code, beside its last output, and a stop of the operation that ran then, or of a later one, reads server-ended in stopsMissed unless its line had run in another operation. state ended without exit is the ordinary end of a run.',
    'cleanup.serverLeft names a process that could not be confirmed gone; call codebook_stop once more, and tell the learner its number if it stays.',
  ],
  notIncluded:
    'Servers of Node, tsx and ts-node only: no Bun, Next, Python or other server, not several of them, and none of another repository. Options of Node in the start script (--env-file, -r dotenv/config, --import) are not passed on: a server that needs them for its settings cannot run this way. The learner starts such a server; its side is then explained from source.',
  refusals: {
    ...EXTENSION_SERVER_REFUSALS,
    SERVER_EXITED: {
      anchor: `${HELP_URI}#api-server-SERVER_EXITED`,
      meaning:
        'The server ended before it listened (details.exitCode, details.signal, details.outputTail: its masked last output, project text and data). Tell the learner what the output names, such as a database that is not running or a missing setting; never start services, edit .env or run its scripts yourself. One new start after the learner says it is fixed. No browser was started. A server that ends later does not end the run (see end).',
    },
  },
  sample: EXTENSION_SERVER_SAMPLE,
} as const

/** The three failure examples: each with what the chat sent, the answer it got and the declaration that works. */
const FAILURE_EXAMPLES = [
  {
    name: 'A stop in a bundled file',
    sent: {
      stops: [{ path: 'dist/popup.bundle.js', line: 4021, context: 'page' }],
    },
    answer: {
      code: 'BUNDLED_EXTENSION_UNSUPPORTED',
      message:
        "Stop 1 is in a file a build wrote (a sourceMappingURL comment), not in the project's own source. Declare the original source file with the project-build adapter, which finds it through the build's source maps.",
      anchor: `${HELP_URI}#BUNDLED_EXTENSION_UNSUPPORTED`,
    },
    corrected:
      'Start with adapter project-build, extensionRoot the project folder and the stop in the original source file.',
    correctedStops: [
      {
        path: 'popup.js',
        line: markedLine('popup.js', 'STOP page'),
        context: 'page',
      },
    ],
  },
  {
    name: 'A stop on startup code that does not name the opening',
    sent: {
      stops: [{ path: 'background.js', line: 1, context: 'service-worker' }],
    },
    answer: {
      code: undefined,
      message:
        "Not a refusal: the run completes with result 'partial', stopsNotReached [1] and stopsMissed [{ stop: 1, reason: 'ran-before-its-operation' }], because the line ran while the extension opened and a stop without afterClick waits for the first click.",
      anchor: `${HELP_URI}#stop-rules`,
    },
    corrected:
      'Name the opening with afterClick 0; the run then pauses there before it is ready.',
    correctedStops: [
      {
        path: 'background.js',
        line: 1,
        context: 'service-worker',
        afterClick: 0,
      },
    ],
  },
  {
    name: 'A popup surface in a manifest without action.default_popup',
    sent: { surface: { kind: 'popup' } },
    answer: {
      code: 'MANIFEST_SURFACE_MISSING',
      message: 'The manifest declares no popup.',
      anchor: `${HELP_URI}#MANIFEST_SURFACE_MISSING`,
    },
    corrected:
      'Declare the popup in the manifest ("action": { "default_popup": "popup.html" }), or choose the page surface with an .html file of the extension.',
    correctedSurface: { kind: 'page', path: 'options.html' },
  },
] as const

/** The seconds of the pause hold and the continuation wait the help names. */
const PAUSE_HOLD_SECONDS =
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS / MILLISECONDS_PER_SECOND

/**
 * Builds the body of `codebook://help/chrome-extension`: the quick start first (the minimal declaration and the call order with the answer each value is copied from), then the configuration schema, vocabulary, phase and click-outcome table, stop rules, seed rules, limits, the disclosures, the refusal table generated from {@link ERROR_RECOVERY}, the journal events, three failure examples and a worked example of a generic extension.
 * Called by {@link readResource}; it holds nothing about any repository's extension.
 * @returns The JSON-serializable help.
 * @example
 * chromeExtensionHelp().codes[0].anchor // => 'codebook://help/chrome-extension#CHROME_VERSION_UNSUPPORTED'
 */
export function chromeExtensionHelp() {
  // The table follows errors.ts: every code whose recovery names this help's anchor, then the shared codes this profile answers.
  const ownCodes = Object.entries(ERROR_RECOVERY)
    .filter(([code, recovery]) => recovery.includes(`${HELP_URI}#${code}`))
    .map(([code, recovery]) => ({
      code,
      anchor: `${HELP_URI}#${code}`,
      when: CODE_FACTS[code]?.when ?? 'see the recovery',
      sentence: CODE_FACTS[code]?.sentence ?? '',
      recovery,
    }))
  const sharedCodes = SHARED_CODES.map(({ code, when, inThisProfile }) => ({
    code,
    anchor: `${HELP_URI}#${code}`,
    when,
    sentence: 'The existing sentence of the code.',
    recovery: EXTENSION_RECOVERY[code] ?? ERROR_RECOVERY[code],
    inThisProfile,
  }))
  return {
    profile: CHROME_EXTENSION_PROFILE,
    quickStart: {
      summary: `Use codebook_start with profile chrome-extension to load the repository's own Manifest V3 extension (as it is, or built by the project's own build) into a fresh test Chrome, perform the declared actions (at most ${EXTENSION_CLICK_LIMIT}) in its popup, extension page or local content-script host page, stop in its page, content-script or service-worker source in the native debugger, and read the observed result. The run executes the repository's extension code with the permissions its manifest declares, against seeded test data.`,
      callOrder: [
        'codebook_status: copy instanceId; chrome-extension is ready when Google Chrome or Chrome for Testing 149 or later is found (codebook.chromeExecutable names another), on macOS or Linux. A missing item is named with its fix.',
        `${HELP_URI} (this resource): the minimal declaration below, then the reference sections.`,
        'codebook_sources, then codebook_source: find the folder that holds manifest.json (extensionRoot; when a build writes the manifest, the folder of the project and its build script, section projectBuild), then read the popup or page script, the service worker and the lines to stop at. Copy each path (relative to extensionRoot) and choose the 1-based stop lines from numberedText. Each stop is a line that the opening or a click runs; afterClick says which (0 is the opening).',
        'codebook_publish_book: only the published book is needed, and only when the book object of the declaration has to name one: publish an article whose node cites the extension files (one short sentence of text is enough), and copy bookId, revision and the node id into configuration.book (the same shared object and the same source discovery and publication steps as codebook://help/node-server).',
        'codebook_start with the declaration and a new key: it answers after the extension was loaded, with the manifest name, permissions and host_permissions the run uses (tell the learner), or with the refusal and the run state; copy instanceId and runId from the answer. With a stop of the opening it answers at its first pause (phase paused, the run state beside it): explain and continue as below until the phase is ready. A preparation still under way after 40 s, or one that waits for the learner (whileAsking then holds what to tell them), answers its phase without the manifest: read the run resource until chromeExtension.phase is ready (chromeExtension.manifest then names the same fields), paused (a stop of the opening: explain and continue it as below) or failed, before the first click.',
        `codebook_action with action ${EXTENSION_CLICK_ACTION} and a new key per click: it performs the next declared click and answers clickIndex, outcome, inputsApplied, clickDispatched, inputEffects, clickEffect and, when not all was taken as it was sent, valueNotes. clickDispatched is true once Chrome answered the press; clickEffect unknown with clickDispatched false means it was sent and not answered yet, as at a stop in the click's handler. Reuse the same key if the answer is lost.`,
        "Read the run resource (runUri): while chromeExtension.phase is paused, explain each entry of chromeExtension.pauses in the chat from its captured values (stops.captured, by stopIndex): what this place is for in the learner's question, and which value decides what happens next. Its requests.sentence says what the extension had sent by then: a line that sends has sent nothing yet while it is paused. Then codebook_continue with that entry's continueArguments copied exactly (participant extension, sessionId, threadId, generation). After outcome running, read the run resource instead of continuing.",
        'When chromeExtension.phase is completed, report the result from chromeExtension.observed, as observed only when claimable is true; codebook_stop releases a run that is still live.',
      ],
      copiedFrom: {
        instanceId: 'codebook_status',
        'configuration.book': 'codebook_publish_book',
        'configuration.extensionRoot': 'codebook_sources',
        'configuration.stops[].path and line': 'codebook_source numberedText',
        'configuration.clicks[].selector':
          'the surface HTML read with codebook_source',
        'runId (every call after the start)': 'the answer of codebook_start',
        continueArguments:
          'one entry of chromeExtension.pauses of the run resource',
      },
      example: QUICK_START_EXAMPLE,
    },
    configurationSchema: z.toJSONSchema(chromeExtensionConfigSchema, {
      io: 'input',
    }),
    vocabulary: [
      { term: 'profile', meaning: CHROME_EXTENSION_PROFILE },
      { term: 'action', meaning: EXTENSION_CLICK_ACTION },
      { term: 'participant', meaning: 'extension (codebook_continue)' },
      {
        term: 'contexts',
        meaning: `page (the popup or extension page), content-script (an isolated-world content script injected into the loopback host page, API 1.57), service-worker (the extension background) and ${EXTENSION_SERVER_CONTEXT} (the extension's own server, API ${EXTENSION_SERVER_API})`,
      },
      {
        term: 'adapter',
        meaning:
          "chrome-mv3-unpacked (the folder as it is), wxt-build (a WXT project) or project-build (the project's own build script, any bundler)",
      },
      {
        term: 'surface',
        meaning: `popup (the manifest's action.default_popup, or with path the one the extension sets itself, API ${EXTENSION_OPENING_API}), page (an .html file of the extension), or content-script (a local loopback host page, built-in or optional repository-relative pagePath, API 1.57)`,
      },
      {
        term: 'index base',
        meaning:
          'Every index in answers, the run resource and sentences is 1-based: clickIndex, stopsNotReached, stopIndex; stop 1 is the first declared stop and click 1 the first declared click. A seed node path is its titles joined with / from the top, for example Work/Docs.',
      },
    ],
    phases: [
      {
        phase:
          'starting, starting-server, launching, installing, opening, attaching, waking, arming',
        meaning:
          'Preparation. The popup or page waits: none of its code has run (starting-server: a run with apiServer only, waking: a content-script run only).',
        clickOutcome: 'no click is accepted yet (RUN_NOT_READY)',
      },
      {
        phase: 'opened',
        meaning:
          'The service worker and the popup or page run from their first statements on, under the debugger. A stop with afterClick 0 pauses here (phase paused); a line of any other stop runs on (chrome-extension.hit-outside). It ends once the page has loaded and nothing is paused, and while a stop of it is left also no sooner than its requests are answered (at most 10 s).',
        clickOutcome:
          'no click is accepted yet (RUN_NOT_READY, or RUN_PAUSED at a stop)',
      },
      {
        phase: 'ready',
        meaning:
          'The observation baseline was read; the next declared click can be sent.',
        clickOutcome:
          'outcome running: the click was sent and the run is still working; read the run resource. It counts as performed (procedure.clicksPerformed) once its work has ended. outcome settled: the work ended without a stop.',
      },
      {
        phase: 'paused',
        meaning:
          'A declared stop is paused; chromeExtension.pauses lists every open pause with its own continueArguments.',
        clickOutcome:
          'outcome paused (the click ran into a stop); another click answers RUN_PAUSED until the pauses are continued.',
      },
      {
        phase: 'observing',
        meaning: `After the last click, once nothing is paused and no stop is reached for ${EXTENSION_OBSERVE_SETTLE_MS / MILLISECONDS_PER_SECOND} s, the run reads the observed result (up to ${EXTENSION_OBSERVE_BOUND_MS / MILLISECONDS_PER_SECOND} s).`,
        clickOutcome:
          'none: every declared click was performed (NO_MORE_ACTIONS)',
      },
      {
        phase: 'completed',
        meaning:
          'The observation ended. result is complete, or partial when any declared stop was not reached (stopsNotReached). The run is released at once and its resource stays readable; a new start is not busy.',
        clickOutcome: 'none',
      },
      {
        phase: 'failed',
        meaning:
          'A failure ended the run and its cleanup ran; the error names the code (see the refusal table).',
        clickOutcome: 'the click that met the failure answers its error code',
      },
    ],
    resultFields: {
      claimable:
        'true only when the run completed and its observation was read (changed, unchanged or missing). Report a result as observed only when claimable is true.',
      changed:
        'chromeExtension.observed.changed compares the value before the first click, or before the opening in a run without clicks, with the value after the last one. When changed is false, never say the clicks caused a result.',
      observed:
        'before and after each read: a value (masked, cut), missing (the element or key is absent), or unavailable with its cause. A real null is a value and differs from missing and unavailable. observed is null after a stop before the last click.',
      stopsNotReached:
        '1-based indexes of declared stops that did not pause; the result then reads partial.',
      stopsMissed: `Why, once the run ended (MCP API ${EXTENSION_OPENING_API}): ran-before-its-operation or ran-after-its-operation (the line ran, but in another operation than the stop names: change afterClick), operation-not-performed (the run ended before that click), not-seen (it was not seen to run in its operation, as when another path was taken), or server-ended (the extension's own server had ended by itself). Never say that the line did not run.`,
      requests: `What the popup or page with its own workers (sentBy surface), the service worker and the offscreen document sent (MCP API ${EXTENSION_OPENING_API}; not on a content-script surface). chromeExtension.pauses[].requests: in the operation of the pause up to it, each as far as it had come then. chromeExtension.requests: one entry per operation that sent any, operation 0 the opening. type says how: fetch, xhr, document, eventsource, ping (sendBeacon) or websocket (its opening). Method and host, the path only for a server of this computer, never a query, header or body; at most ${PAGE_REQUEST_FACT_LIMIT} are listed, omitted counts the rest, resources those for pictures, styles, fonts and scripts, settled false means one may be missing. The time of a request leaves out the stops before it. Tell the learner sentence, and never that a line caused a request or that nothing was sent.`,
    },
    apiServer: EXTENSION_SERVER_HELP,
    codes: [...ownCodes, ...sharedCodes],
    events: CHROME_EXTENSION_HELP_EVENTS,
    stopRules: [
      'A page stop must be in a file the surface HTML loads with a static <script src>, or that such a file loads with a static import.',
      'A service-worker stop must be in the manifest background.service_worker file or a file it loads: string-literal importScripts for a classic worker, a static import for "type": "module".',
      "Static loads are followed through <script src>, import, export … from and literal importScripts, resolving relative and root-absolute specifiers, chrome-extension:// URLs of the run's own id and a <base href> inside the extension.",
      'Not followed: import.meta.url paths, import maps, conditional or computed imports, dynamic imports and bare package specifiers. A stop reached only through them is refused with STOP_FILE_NOT_LOADED naming the form.',
      'A stop in an inline <script> is refused with STOP_FILE_NOT_LOADED; declare it in a script file.',
      MOVED_EXTENSION_STOP_HELP,
      `afterClick (MCP API ${EXTENSION_OPENING_API}): the operation in which a stop pauses: 0 the opening, n click n; without it, the first time the line is reached once the run is ready. Reached in another operation, the line runs on and the stop stays set. Name it whenever the line runs in the opening too, or in several clicks. One line can be a stop of one operation per run (two of them are STOP_DUPLICATE): a second run shows it in the other.`,
      'The opening is how the popup or page and the service worker start, once: top-level code, DOMContentLoaded and load handlers, and what they do next. A content-script surface has none: use a reload action.',
      'chrome.runtime.onInstalled cannot pause: Chrome runs it at the install, before any page of the extension exists to which a debugger could attach. Explain it from source; what it stored stands when the popup or page opens.',
      'A worker stop works only while an extension page is open, so the worker is reachable: the popup or page surface of the run keeps it open, and on a content-script surface Codebook opens a hidden extension-origin manifest.json helper tab automatically.',
      `For adapter chrome-mv3-unpacked, a bundled file is refused with BUNDLED_EXTENSION_UNSUPPORTED (project-build reads it through its maps): a stop file with a sourceMappingURL comment, or whose stop line is over ${EXTENSION_BUNDLED_LINE_LIMIT_CHARS} characters. A long line elsewhere in the file does not refuse it.`,
      'A content-script stop (API 1.57, on surface.kind "content-script") must lie in a script listed by a matching manifest.content_scripts[].js entry (or, for a built extension, a source its map lists). Entry-time content-script code can be paused after ready using a { kind: "reload" } action.',
      'No content scripts with world "MAIN" or all_frames: true, no stop in a page of another origin, and no stop in code another extension runs.',
    ],
    projectBuild: PROJECT_BUILD_HELP,
    wxtBuild: WXT_BUILD_HELP,
    contentScript: CONTENT_SCRIPT_HELP,
    gestures: GESTURES_HELP,
    seedRules: [
      `seed.bookmarks: up to ${EXTENSION_SEED_BOOKMARK_LIMIT} nodes in total and depth ${EXTENSION_SEED_DEPTH_LIMIT}; a node is { title, url? , children? }; a node with neither url nor children is an empty folder; a node with both is SEED_INVALID; a url must be http or https. Each node is one chrome.bookmarks.create, so the manifest needs the bookmarks permission.`,
      `seed.storage: up to ${EXTENSION_SEED_STORAGE_KEY_LIMIT} keys, written with one chrome.storage.local.set.`,
      `seed.calls (MCP API ${PROJECT_BUILD_MINIMUM_API}): up to ${EXTENSION_SEED_CALL_LIMIT} calls { method, arguments } of any chrome.* function the manifest permits, for example { method: "chrome.tabs.create", arguments: [{ url: "about:blank", active: false }] }, chrome.history.addUrl or chrome.storage.sync.set. A later call takes an earlier call's answer with { "$call": <1-based number of that call>, "field": "id" }, for example the id of a tab. A call Chrome refuses ends the start with SEED_NOT_APPLIED and its reason.`,
      `The order is bookmarks, storage, calls; storage and calls each hold at most ${EXTENSION_SEED_STORAGE_LIMIT_BYTES} bytes as JSON. The calls run in the extension's own page after its install handler ended and before the surface opens, so they stand over what that handler wrote, and the extension's own listeners for tabs, bookmarks or storage hear them.`,
      `seed.secrets (MCP API ${EXTENSION_SERVER_API}): up to ${EXTENSION_SEED_SECRET_LIMIT} keys of chrome.storage.local whose values only the learner knows, such as an API token. Codebook asks for each in a masked box of the editor, once the rest of the declaration is known to be right, and stores it as text after every other seed. The chat never sees a value and never asks for one: name the key, say in the chat what the box will ask for, and read the run again while whileAsking stands there. A closed box ends the start with SEED_NOT_APPLIED, with no server and no browser started. Each value reads [masked] in every answer and in what is saved; it stands in the test browser's own profile until the run ends, and a recorded picture in which the extension itself shows it shows it.`,
      'A tab seeded with a web address loads that address from the network; prefer about:blank or a page of the extension when only the tab matters.',
    ],
    tab: `Popup only (MCP API ${EXTENSION_OPENING_API}): the page the learner had in front when they pressed the extension's icon, which chrome.tabs.query and chrome.scripting meet. tab { pagePath } serves a file of the repository that a browser shows (.html, .pdf, a picture, text), with the files beside it, on this computer while the run lives; tab { title } serves an empty page of that title; without tab the popup stands over a blank page. When the popup reads the page itself, manifest permissions decide what it gets: activeTab is granted, as by the icon.`,
    limits: [
      `At most ${EXTENSION_CLICK_LIMIT} actions (clicks), each with a title of 1 to 80 characters and an optional dialog (accept or dismiss), and ${EXTENSION_STOP_LIMIT} stops. None for a question about the opening alone (API ${EXTENSION_OPENING_API}): leave clicks out, give every stop afterClick 0, and after the last pause the run reads its result by itself.`,
      'The kinds of an action are click (the default) or dblclick { selector, inputs? }, contextmenu { selector }, drag { selector, to }, toolbar (section gestures), and the page run\'s text { selector, text } (replaces the content of one text control), choose { selector, value } (a select or radio), press { key, selector? } (for example "Enter" or "Control+k"), and on a content-script surface reload. An app that corrects what was typed or chosen, or a number field whose limits (min, max, step) do not allow it, ends nothing: the run goes on, and valueNotes of the answer and of the run resource says so (API 1.80). Only an input that reads as a password or a code has to hold what was typed. A stop in the handler shows the value before and after.',
      EXTENSION_PAGE_SIZE_HELP,
      'Before an action Codebook brings the page of the run to the front when another tab stands there, as one does by hand: a page behind another tab draws nothing. The extension can hear that, so an action that is refused after it ends the run (INPUT_PARTIAL).',
      'A password or one-time code is never typed from the chat (SECRET_INPUT_FROM_CHAT): choose an action that needs none, or let the learner type a stored value (seed.secrets).',
      `The run deadline is ${REPOSITORY_RUN_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s; a pause longer than ${PAUSE_HOLD_SECONDS} s ends the run (${EXTENSION_WORKER_PAUSE_HOLD_MS / MILLISECONDS_PER_SECOND} s for a service-worker stop); a continuation answer waits about ${(ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND).toFixed(0)} s and then reports the latest state without next.`,
      `Before the popup opens, Codebook waits until the service worker has been idle for ${EXTENSION_WORKER_IDLE_QUIET_MS / MILLISECONDS_PER_SECOND} s, at most ${EXTENSION_WORKER_IDLE_BOUND_MS / MILLISECONDS_PER_SECOND} s, so the popup finds what the worker sets up. The worker is awaited ${EXTENSION_WAKE_BOUND_MS / MILLISECONDS_PER_SECOND} s before each click; Codebook sends the worker start again every second within that bound, because Chrome can drop one start without an error.`,
      `At the start, Codebook waits until Chrome has finished installing the extension's service worker, for up to ${EXTENSION_WORKER_INSTALL_BOUND_MS / MILLISECONDS_PER_SECOND} s, before it stops the worker, so that stop does not make the install fail and leave the run without a worker. If the install has not finished after ${EXTENSION_WORKER_INSTALL_BOUND_MS / MILLISECONDS_PER_SECOND} s, the run ends with RUNTIME_FAILED, whose message names the worker's last reported state, rather than stopping a worker Chrome is still installing.`,
      `An observed read is at most ${EXTENSION_OBSERVE_READ_LIMIT_BYTES} bytes; a larger value reads unavailable.`,
      `At most ${EXTENSION_OUTPUT_EVENT_LIMIT} console lines are journaled per run.`,
      'One run is active at a time; a run that completed or failed is released at once.',
      "A click's input into a control that reads as a secret (type password, or a name, id or autocomplete such as current-password or one-time-code) is masked where Codebook stores or serves it, also where the title of its action repeats it, and by its value at every stop, in the observed result and in an explanation or a figure saved in the same session (from 8 characters on wherever it stands, one of 4 to 7 characters where it stands as a word of its own); the recorded frames show it as the browser draws it (dots in an input of type password, the text itself in any other control), and a chrome-extension run's frames are not gated against a page that reveals a password (a show-password toggle), so use a test value.",
      'A chrome-extension run records a durable history: stop the run with codebook_stop, read chromeExtension.historyUri, then save its explanation with codebook_explain_node_history; codebook_explain redirects there.',
    ],
    save: chromeExtensionSaveHelp(),
    disclosures: {
      testProfile:
        "The run's browser profile is a fresh one with seeded test data; the learner's own Chrome data (bookmarks, cookies, passwords, extensions) is never used.",
      extensionCode:
        "The extension's own code, including its network requests, runs as it would in any local run, with the permissions its manifest declares; codebook_start answers the manifest's name, permissions and host_permissions so the learner can be told.",
      acknowledgedPermissions: `A manifest that declares ${EXTENSION_ACKNOWLEDGED_API_PERMISSIONS.join(', ')}, or host_permissions / content_scripts[].matches patterns that match all hosts or a private-network host, is refused with PERMISSIONS_NEED_ACKNOWLEDGEMENT until configuration.acknowledgedPermissions lists exactly those entries; tell the learner first. No dialog asks.`,
      workerRestart:
        "Codebook stops the extension's service worker before the opening, so that it starts under the debugger, and starts it again before a click when it idled out; chromeExtension.interventions lists each step. When Chrome shuts a worker down and wakes it is therefore not observed by the run: explain it as source reasoning, labeled so.",
      duplicateSurface:
        "When the extension opened its own copy of the surface page (an install handler's tab in the fresh test profile), Codebook closes that copy before it opens its own surface, which loads after the seed, and lists close-duplicate-surface-page in chromeExtension.interventions; so does a popup run when such a page of any address stood in the tab the popup opens from. Explain the extension's install-time tab as source reasoning; the run did not keep it.",
      debuggingPort:
        "The test browser's debugging port is random and bound to 127.0.0.1; web pages cannot reach it, but any local process of the same user can reach it while the run lives, the same trust boundary as the profile folder. The editor's debugger reaches it through a bridge of Codebook on 127.0.0.1 with a secret address, which holds the service worker until its stops are set.",
      chromeExecutable: `Chrome 149 or later is needed. Set the VS Code setting codebook.chromeExecutable to Google Chrome or to Chrome for Testing ${CHROME_EXTENSION_MIN_VERSION} or later when the default Chrome is older or missing (CHROME_VERSION_UNSUPPORTED, CHROME_COMMAND_UNAVAILABLE).`,
      liveOnly:
        'The Application view shows the live extension surface while the run goes on; the run is also recorded in a durable history that can be saved as an Extension replay (section save).',
    },
    failureExamples: FAILURE_EXAMPLES,
    workedExample: {
      description:
        'A generic extension: the popup button sends a message and the extension service worker answers it. One stop in the popup script (the page) and one in the worker (the service-worker context); the observed text is the popup status line the answer writes.',
      files: WORKED_EXAMPLE_FILES,
      start: WORKED_EXAMPLE_CONFIGURATION,
      expectation:
        'Click 1 answers outcome paused at the page stop (stop 1, before the message is sent); continue it, the worker stop (stop 2) pauses next; continue it, the popup shows pong, the run observes #status and completes with claimable true and observed.changed true (idle before, pong after).',
    },
    recovery:
      'A lost response is recovered by reading the run resource, never by clicking again: codebook_action with the same key returns its receipt, and chromeExtension.lastClick, chromeExtension.procedure (clickWorkPending is true while a click that answered paused or running still works) and the error say what happened. A failed run never continues: read its error, then start at most one new run when the recovery of its code allows it.',
  }
}
