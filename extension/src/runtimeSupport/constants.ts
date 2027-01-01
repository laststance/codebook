export const ACTIVE_TIMEOUT_MS = 20_000
/** The inspector option of a node or tsx launch of a server or a script: a free loopback port, paused before the entry's first line until the debugger releases it. The baseline switch (`baselineTierOff.ts`) takes it out of `process.execArgv`, so no forked child waits for a debugger of its own. */
export const LAUNCH_INSPECTOR_OPTION = '--inspect-brk=127.0.0.1:0'
/**
 * How long {@link BrowserViewport} waits for its lease's owner to answer whether the pane is to come to the front without the keyboard ({@link ViewportLease.comesWithoutKeyboard}), before it reveals the pane as if the keyboard had been given to nobody. The owner's answer is two reads of the editor and one focus command, which the editor answers within tens of milliseconds; a reveal that waits also holds every placement queued behind it, whose own waits last five seconds, so the bound lies well below that and well above the answer's usual time.
 * @example await settledWithin(answered, KEYBOARD_OWNER_ANSWER_TIMEOUT_MS)
 */
export const KEYBOARD_OWNER_ANSWER_TIMEOUT_MS = 2_000
export const RUN_TIMEOUT_MS = 120_000
export const CAPTURE_TIMEOUT_MS = 3_000
/** How long the page may take to answer the first and the last picture of a browser run ({@link ConfiguredBrowserRun}): it is not paused then, so on a busy computer it answers late, not never, unlike a paused page, which gets {@link CAPTURE_TIMEOUT_MS}. */
export const RUNNING_PAGE_CAPTURE_TIMEOUT_MS = 10_000
export const VIEWPORT_ACK_TIMEOUT_REASON =
  'Viewport frame acknowledgement timed out'
export const POLL_INTERVAL_MS = 50
export const HOLD_DURATION_MS = 40_000
export const CONTROL_RESPONSE_LIMIT_MS = 2_000
export const INJECTED_DELAY_MS = 4_500
export const INTERFERENCE_DELAY_MS = 500
export const WATCHDOG_INTERVAL_MS = 100
export const HTTP_BODY_LIMIT_BYTES = 4_096
export const FOCUS_ATTEMPT_LIMIT = 4
export const CDP_BRIDGE_PAYLOAD_LIMIT_BYTES = 16 * 1024 * 1024
export const CDP_BRIDGE_PENDING_LIMIT = 64
/** The size of a run's page in CSS pixels, near that of an ordinary browser window: below about 1024 pixels most applications draw their phone layout, and a learner then asks about something that the run does not show. */
export const DEFAULT_PAGE_SIZE = { width: 1280, height: 800 } as const
/** How wide a run may declare its page: from the narrowest phone to a full HD screen. */
export const PAGE_WIDTH_LIMITS_PX = { min: 320, max: 1920 } as const
/** How high a run may declare its page: up to a full HD screen. A study keeps ten pictures at most (before, eight stops, after); of a page full of grained photos they take 56 of the 64 MiB that a study may have at 1920 × 1080, and 62 at 1920 × 1200, which leaves too little for its sources. */
export const PAGE_HEIGHT_LIMITS_PX = { min: 480, max: 1080 } as const
/** Chrome caps an extension popup at 800 x 600 CSS px, so a popup screencast needs no larger frame. */
export const EXTENSION_POPUP_MAX_WIDTH_PX = 800
/** Chrome caps an extension popup at 800 x 600 CSS px (height side of {@link EXTENSION_POPUP_MAX_WIDTH_PX}). */
export const EXTENSION_POPUP_MAX_HEIGHT_PX = 600
export const STREAM_TELEMETRY_INTERVAL_MS = 1_000
export const NANOSECONDS_PER_MILLISECOND = 1_000_000
export const SCENARIOS = [
  'normal',
  'hold',
  'duplicate',
  'continue-race',
  'manual-race',
  'cdp-resume',
  'decoy',
  'stale-script',
  'source-drift',
  'unbound',
  'capture-timeout',
  'disconnect',
  'terminate',
  'disconnect-after',
  'cancel-prepare',
  'cancel-browser',
  'cancel-attach',
  'missing-capability',
  'missing-endpoint',
  'ambiguous-target',
  'missing-browser',
  'viewport-close',
  'viewport-reload',
  'viewport-timeout',
] as const
export type Scenario = (typeof SCENARIOS)[number]
/**
 * The areas of a debug adapter's `invalidated` event after which the editor handles the stops of that session again, opening the paused file with the keyboard: `all`, `threads` and `stacks` (VS Code 1.140 and Cursor 3.23); read by {@link isDebugStopsInvalidation}. An event for `variables` only refreshes the views.
 * @example STOP_HANDLING_INVALIDATION_AREAS.has('variables') // => false
 */
export const STOP_HANDLING_INVALIDATION_AREAS: ReadonlySet<string> = new Set([
  'all',
  'threads',
  'stacks',
])
/**
 * The stop reasons at which the editor focuses a frame even when its source is deemphasized (VS Code 1.140 and Cursor 3.23, `getTopStackFrame`); at every other reason it skips such frames. Read by {@link editorsPausedFrame}.
 * @example DEEMPHASIZED_FRAME_STOP_REASONS.has('pause') // => false: a pause in a file of skipFiles focuses the first frame outside it
 */
export const DEEMPHASIZED_FRAME_STOP_REASONS: ReadonlySet<string> = new Set([
  'breakpoint',
  'step',
  'function breakpoint',
])
/**
 * How many frames of a stopped thread the editor has loaded when it picks the frame to focus for a stop: the top one, and the next 19 it asks for 420 ms later (`refreshTopOfCallstack`, `fetchCallStack(1)` then `fetchCallStack(19)`, VS Code 1.140 and Cursor 3.23). Read by {@link editorsPausedFrame}; frames the learner loads later in the Call Stack view are no candidates.
 * @example frames.slice(0, EDITOR_STOP_FOCUS_FRAME_COUNT)
 */
export const EDITOR_STOP_FOCUS_FRAME_COUNT = 20
/**
 * The editor's debug requests that let a stopped thread run, forward or backward: after the adapter grants one, both editors fire a simulated `continued` event for it unless the session stopped again first (`RawDebugSession` of VS Code 1.142.0 and Cursor 3.23.23: `continue`, `next`, `stepIn`, `stepOut`, `stepBack` and `reverseContinue`, which the editor sends only to an adapter that supports stepping back, and `restartFrame` and `goto`).
 * Read by {@link isDebugResumeMessage} (a session that goes on), {@link StoredDebugStops} (a request whose granted answer drops its thread's stored stop), and the owned runs' trackers (a client resume that revokes a captured pause).
 * @example RESUME_COMMANDS.has('reverseContinue') // => true
 */
export const RESUME_COMMANDS = new Set([
  'continue',
  'next',
  'stepIn',
  'stepOut',
  'stepBack',
  'reverseContinue',
  'restartFrame',
  'goto',
])
/**
 * The V8 flag that turns the baseline compiler (Sparkplug) off; Codebook's baseline switch sets it in each Node process Codebook starts under the debugger: the preload a node or tsx launch requires first (`baselineTierOff.ts`) and the module a debugged Next launch imports first ({@link BASELINE_TIER_OFF_IMPORT_URL}).
 * Why: Node 24 and 26 confirm a breakpoint set inside a function that already runs as baseline code and then skip it when no closure of that function is alive at that moment, which is the normal state of a callback between two calls (Cycle 0168, Issue 423). Without baseline code a function stays in the interpreter, where breakpoints are checked, until an optimizing tier takes it, and those tiers are invalidated when a breakpoint is set.
 * Why it is never an option of the command line itself: Next moves the command line's options into `NODE_OPTIONS` for its forked server, where Node refuses this flag, and a V8 flag in `process.execArgv` breaks code that hands its `execArgv` to a worker thread (`ERR_WORKER_INVALID_EXEC_ARGV`).
 */
export const V8_BASELINE_TIER_OFF_FLAG = '--no-sparkplug'
/** How long one repository run may take; the test bootstraps give it to a test in place of the timeout its file gives it. */
export const REPOSITORY_RUN_TIMEOUT_MS = 600_000
