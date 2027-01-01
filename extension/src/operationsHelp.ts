import {
  ASK_LEARNER_SECRET,
  ENTRY_MISS_API,
  MILLISECONDS_PER_SECOND,
  OPERATION_PRESS_REASONS,
  OPERATION_SETTLE_BOUND_MS,
  OPERATION_SETTLE_QUIET_MS,
  PAGE_ANSWER_LIMIT_MS,
  REPLAY_DEBUG_ENGINE_INTERNAL_NAMES,
  REPLAY_DEBUG_INTERNALS_NOT_RECORDED,
  REPOSITORY_ADAPTER_PAUSE_LIMIT_MS,
  REPOSITORY_OPERATION_ACTION,
  REPOSITORY_OPERATION_LIMIT,
  PRESS_MINIMUM_API,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  SECONDS_PER_MINUTE,
  SECRET_FRAME_VALUE_COPY_MIN_CHARS,
  PAGE_NOT_DRAWN_STUDY_VERSION,
  RESULT_CONDITION_RULE,
  SERVER_STOP_IMAGE_UNAVAILABLE_TEXT,
  GUARDED_VISIT_API,
  OTHER_SITE_API,
  SEVERAL_PAGES_API,
  SERVER_STOP_PAGE_NOT_DRAWN_TEXT,
  STOP_IMAGE_UNAVAILABLE_TEXT,
  type PressRefusalReason,
  TYPED_TEXT_MINIMUM_API,
  TYPING_CHARACTER_LIMIT,
  TYPING_DURATION_LIMIT_MS,
  TYPING_PACE_MAX_MS,
  TYPING_PACE_MIN_MS,
  UNMET_DECLARATION_MINIMUM_API,
  EXPLAIN_A_STOP,
} from './constants'
import { ERROR_RECOVERY, type ErrorCode } from './errors'
import { PAGE_REQUESTS_FORMAT_CLAUSE } from './pageRequestsHelp'
import { ACTIVE_TIMEOUT_MS } from './runtimeSupport/constants'

/**
 * Every code a version 3 run adds, in the order the help's error table lists them: the refusals of one operation, then the failures that end a run.
 * The recovery text of each code names the anchor `codebook://help/repository-browser#<CODE>` that {@link operationsHelp} serves.
 */
export const OPERATIONS_ERROR_CODES = [
  'OPERATIONS_NOT_CONFIRMED',
  'OPTION_NOT_AVAILABLE',
  'INPUT_NOT_ACCEPTED',
  'CONTROL_KIND_NOT_SUPPORTED',
  'SECRET_INPUT_FROM_CHAT',
  'SECRET_INPUT_VISIBLE',
  'NAVIGATION_BEFORE_LAST_OPERATION',
  'NAVIGATION_NOT_SETTLED',
  'OPERATION_PAGE_NOT_SHOWN',
  'OPERATION_DOCUMENT_CHANGED',
  'OPERATION_ADDRESS_NOT_OPENED',
  'OPERATION_AFTER_NOT_MET',
  'RUN_FAILED_UNEXPECTEDLY',
  'SECRET_BECAME_VISIBLE',
  'SIGN_IN_REQUIRED',
  'SIGN_IN_IN_PROGRESS',
  'SIGN_IN_PROFILE_IN_USE',
  'SIGN_IN_PROFILE_UNUSABLE',
  'SIGN_IN_ORIGIN_REFUSED',
  'SERVER_STOP_NOT_REACHED',
  'ENTRY_LOAD_TIMEOUT',
] as const satisfies readonly ErrorCode[]

/** One code of {@link OPERATIONS_ERROR_CODES}. */
type OperationsErrorCode = (typeof OPERATIONS_ERROR_CODES)[number]

/**
 * A valid version 3 configuration, generic on purpose: every identity and hash is a placeholder the agent replaces with the value the step named in {@link OPERATIONS_QUICK_START_COPY_FROM} returned.
 * It declares one operation of each kind, the password as `secret: "ask-learner"`. The help serves it as `operationsQuickStart.configuration`, and a test parses it with the public schema so it cannot drift from the schema.
 */
export const OPERATIONS_QUICK_START_CONFIGURATION = {
  version: 3,
  adapter: 'next-dev-webpack',
  book: {
    bookId: 'my-article',
    revision: 1,
    nodeId: 'my-node',
    anchorIndex: 0,
  },
  source: {
    path: 'src/app/signup/form.tsx',
    hash: '0000000000000000000000000000000000000000000000000000000000000000',
    line: 24,
    column: 5,
  },
  participant: 'browser',
  afterOperation: 4,
  entryPath: '/signup',
  before: [{ kind: 'visible', selector: '#email' }],
  after: [
    {
      kind: 'text',
      selector: '[data-testid="result"]',
      equals: 'Account created',
    },
  ],
  operations: [
    {
      kind: 'text',
      title: 'Type the email',
      selector: '#email',
      text: 'learner@example.test',
    },
    {
      kind: 'text',
      title: 'Type the password',
      selector: '#password',
      secret: ASK_LEARNER_SECRET,
    },
    {
      kind: 'choose',
      title: 'Choose the plan',
      selector: '#plan',
      value: 'basic',
      after: [{ kind: 'text', selector: '#plan-summary', equals: 'Basic' }],
    },
    {
      kind: 'click',
      title: 'Submit the form',
      selector: 'button[type="submit"]',
    },
  ],
  inspections: [{ path: 'value', mode: 'value', required: true }],
} as const

/**
 * A complete configuration of a path over three pages of a Next application: signing in, the list it leads to, and the form behind a link of the list, with a stop on each later page.
 * Served as `operationsSeveralPages.configuration`: a chat that starts here needs no second section. Every path, selector and line is a placeholder; a test parses it with the live schema.
 */
export const SEVERAL_PAGES_CONFIGURATION = {
  ...OPERATIONS_QUICK_START_CONFIGURATION,
  source: {
    path: 'src/app/items/page.tsx',
    hash: '0000000000000000000000000000000000000000000000000000000000000000',
    line: 12,
    column: 3,
  },
  participant: 'server',
  afterOperation: 3,
  page: '/items',
  inspections: [{ path: 'items.length', mode: 'value', required: true }],
  entryPath: '/sign-in',
  before: [{ kind: 'visible', selector: '#email' }],
  after: [
    { kind: 'text', selector: '[data-testid="newest"]', equals: 'First' },
  ],
  operations: [
    {
      kind: 'text',
      title: 'Type the email',
      selector: '#email',
      text: 'learner@example.test',
    },
    {
      kind: 'text',
      title: 'Type the password',
      selector: '#password',
      secret: ASK_LEARNER_SECRET,
    },
    { kind: 'click', title: 'Sign in', selector: 'button[type="submit"]' },
    {
      kind: 'click',
      title: 'Open the form',
      selector: 'a[href="/items/new"]',
      page: '/items',
    },
    {
      kind: 'text',
      title: 'Type the title',
      selector: '#title',
      text: 'First',
      page: '/items/new',
    },
    { kind: 'click', title: 'Create', selector: '#create' },
  ],
  additionalStops: [
    {
      participant: 'browser',
      afterOperation: 4,
      page: '/items/new',
      source: {
        path: 'src/components/item-form.tsx',
        hash: '0000000000000000000000000000000000000000000000000000000000000000',
        line: 18,
        column: 3,
      },
      anchorIndex: 1,
      inspections: [{ path: 'count', mode: 'value', required: true }],
    },
  ],
} as const

/** A valid configuration that opens a guarded page without a sign-in: the run starts where such a visitor lands, opens the address, pauses in the project's proxy and ends on the page the application sends the visitor to. Generic on purpose, as {@link SEVERAL_PAGES_CONFIGURATION}. */
export const GUARDED_VISIT_CONFIGURATION = {
  ...OPERATIONS_QUICK_START_CONFIGURATION,
  source: {
    path: 'src/proxy.ts',
    hash: '0000000000000000000000000000000000000000000000000000000000000000',
    line: 9,
    column: 3,
  },
  participant: 'server',
  afterOperation: 1,
  page: '/items',
  inspections: [{ path: 'hasSession', mode: 'value', required: true }],
  // Without it the run starts with the learner's saved sign-in, where there is one, and the proxy lets the visit pass.
  session: 'fresh',
  entryPath: '/sign-in',
  before: [{ kind: 'visible', selector: '#email' }],
  after: [{ kind: 'visible', selector: '#email' }],
  operations: [
    {
      kind: 'open',
      title: 'Open the list without signing in',
      path: '/items',
    },
  ],
} as const

/**
 * A complete version 3 configuration for a stop in the proxy at the visit of the first page, on Turbopack: no operation leads there, and no page is named.
 * Served as `operationsSeveralPages.guardOfAPage.configurationFirstPage`. Every path, selector and line is a placeholder, as in {@link GUARDED_VISIT_CONFIGURATION}.
 */
export const FIRST_VISIT_CONFIGURATION = {
  ...GUARDED_VISIT_CONFIGURATION,
  runsIn: 'proxy',
  afterOperation: 0,
  // The JSON that the help serves leaves these two out.
  page: undefined,
  operations: undefined,
} as const

/** Where each placeholder of {@link OPERATIONS_QUICK_START_CONFIGURATION} is copied from. */
const OPERATIONS_QUICK_START_COPY_FROM = {
  'book.bookId, book.revision, book.nodeId':
    'the answer of codebook_publish_book (the published article); book.anchorIndex is the index of the cited anchor in that node',
  'source.path, source.hash':
    'the answer of codebook_source for the file the stop is in (the same path and full SHA-256 as the article cites)',
  'source.line, source.column':
    'one-based position in the numberedText of that codebook_source answer, on a line that the operation named by afterOperation makes run',
  'afterOperation (the configuration and every additionalStops entry)':
    'the one-based number of the operation from whose input on the stop is watched; the numbers never decrease along the declared stops',
  entryPath:
    'the path of the page the flow starts on, as the browser address bar shows it',
  'before, after':
    'conditions read from the source or the rendered page: before holds on the fresh page, after holds once the last operation took effect (the last operation without its own after uses this one) and must not hold before it, unless that operation opens an address; never guess a library default',
  'operations[].selector':
    'a CSS selector accepted by querySelectorAll that matches exactly one visible enabled control; read from the source or the rendered page',
  'operations[].value of a choose':
    'the value attribute of an option the native select really offers',
  'inspections[].path':
    'a primitive the stop can read at that line, found in the same source',
  instanceId:
    'codebook_status (copy it into every later tool call; recopy it after a restart)',
} as const

/** How long the saved-session confirmation waits for the learner, in whole minutes, as the help words it. */
const CONFIRMATION_WAIT_MINUTES =
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS /
  MILLISECONDS_PER_SECOND /
  SECONDS_PER_MINUTE

/**
 * A neutral `press` operation for the help: a key the app's own handler tests, and an `after` condition only the opened UI satisfies.
 * Every selector and title is a placeholder the agent replaces with values read from the app's source; a test parses it inside a configuration with the live schema, so it cannot drift from the schema.
 */
const OPERATIONS_PRESS_EXAMPLE = {
  kind: 'press',
  title: 'Close the open panel',
  key: 'Escape',
  after: [{ kind: 'visible', selector: '#closed-notice' }],
} as const

/** What each refusal of a press says and how to fix it, keyed by the closed list {@link OPERATION_PRESS_REASONS}; the `Record` type makes a reason added there fail to compile until it has a row. */
const PRESS_REFUSAL_ROWS: Record<
  PressRefusalReason,
  { when: string; path: string; fix: string }
> = {
  'press-focus-in-text-entry': {
    when: 'The press declares no selector and the key would go to the focused text-entry control, where it would be typed: a textarea, a select, a contenteditable element, or an input of any type except button, submit, reset, checkbox, radio, range, image, file, color and hidden.',
    path: 'operations[i]',
    fix: 'Declare operations[i].selector as that control if the key is meant for it; otherwise add an earlier click on a non-text element to move focus away.',
  },
  'press-secret-control': {
    when: 'The key would go to a control that reads as a secret.',
    path: 'operations[i], or operations[i].selector when the press declares a selector',
    fix: `A key never goes to a secret control: click the submit control, or use secret: "${ASK_LEARNER_SECRET}" on a text operation.`,
  },
  'press-target-not-focusable': {
    when: 'The declared selector names an element that cannot take focus.',
    path: 'operations[i].selector',
    fix: 'Omit selector to send the key to the page, or name a focusable element.',
  },
  'press-focus-changed': {
    when: 'Focus moved between the check and the send, so nothing was sent.',
    path: 'operations[i], or operations[i].selector when the press declares a selector',
    fix: 'Name the element the key is meant for with operations[i].selector; Codebook then focuses it right before the key. With a selector declared, the page itself moved the focus on after that: name the element that has it then, if the key is meant for that one.',
  },
  'press-focus-in-frame': {
    when: 'The focus or the declared target is a frame (iframe, frame, object or embed) whose content Codebook cannot read.',
    path: 'operations[i], or operations[i].selector when the press declares a selector',
    fix: 'Click an element of the top document to move focus out of the frame, or name a top-document element with operations[i].selector.',
  },
  'press-after-already-holds': {
    when: "The press's own after conditions already hold before the key, so they could not prove it worked.",
    path: 'operations[i].after',
    fix: 'Declare an after condition that only the opened UI satisfies.',
  },
}

/** The settle bound in whole seconds, as the help words it. */
const SETTLE_BOUND_SECONDS = OPERATION_SETTLE_BOUND_MS / MILLISECONDS_PER_SECOND

/** How long a run waits for its result, in whole seconds, as the help words it. */
const RESULT_BOUND_SECONDS = ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND

/**
 * Reads the audience a recovery text of {@link ERROR_RECOVERY} names, so the help's error table cannot disagree with the error.
 * @param code - A code of {@link OPERATIONS_ERROR_CODES}.
 * @returns `learner` or `chat`; an empty text when the recovery names none.
 * @example operationsAudienceOf('OPERATIONS_NOT_CONFIRMED') // => 'learner'
 */
function operationsAudienceOf(code: OperationsErrorCode): string {
  return /^Audience: (\w+)\./.exec(ERROR_RECOVERY[code])?.[1] ?? ''
}

/**
 * Builds the version 3 part of `codebook://help/repository-browser`: a quick start with a complete valid configuration, the sections "Declare operations" and "Secrets and masking", and the error table with one anchor per code.
 *
 * Why it exists: an agent that must drive several steps of a web flow (type, choose an option, click) needs the whole route, the limits and the secret rules before it reads the long single-click sections. Called by the resource reader for the repository-browser help, which spreads these keys after {@link nextHelp}.
 *
 * @returns Keys to spread into the help object: `operationsQuickStart`, `operationsDeclare`, `operationsSeveralPages`, `operationsPress`, `operationsSecrets` and `operationsErrorCodes`, the last derived from {@link OPERATIONS_ERROR_CODES} with each code's audience and recovery taken from {@link ERROR_RECOVERY}.
 * @example
 * const help = { ...viteHelp(), ...nextHelp(), ...operationsHelp() }
 * help.operationsErrorCodes.codes.OPTION_NOT_AVAILABLE.anchor // => 'codebook://help/repository-browser#OPTION_NOT_AVAILABLE'
 */
export function operationsHelp() {
  return {
    operationsQuickStart: {
      anchor: 'codebook://help/repository-browser#operations-quick-start',
      summary: `For a web flow of several steps, configuration version 3 declares up to ${REPOSITORY_OPERATION_LIMIT} ordered operations (type text, choose an option of a native select, click) and sends them one at a time with ${REPOSITORY_OPERATION_ACTION}. Use it only when codebook_status lists 3 in profiles[].configurationVersions; otherwise use version 2.`,
      decision: [
        {
          need: 'one click, with optional prepared text typed before it',
          use: 'version 1 (one source file) or version 2 (cross-file or server stops): initialInputs and one action, sent with repository-click',
        },
        {
          need: 'several operations in order (text, choose, click), or stops after different operations',
          use: `version 3: operations, sent with ${REPOSITORY_OPERATION_ACTION}, one call per operation`,
        },
        {
          need: 'a path that leads to further pages of a Next application (signing in, then a list, then a form)',
          use: `one version 3 run with page on the stops and operations of those pages (API ${SEVERAL_PAGES_API} or later): codebook://help/repository-browser/operationsSeveralPages. Never one run for each page`,
        },
        {
          need: 'a page without having signed in, or loaded again',
          use: `kind "open" (API ${GUARDED_VISIT_API}): operationsSeveralPages`,
        },
        {
          need: 'a screen or menu that only a keyboard shortcut opens',
          use: `version 3 with a press operation (API ${PRESS_MINIMUM_API} or later): read the app's own shortcut handler for the key, then see codebook://help/repository-browser#press`,
        },
        {
          need: 'a password, a one-time code or another secret typed into the page',
          use: `version 3 with a text operation declared secret: "${ASK_LEARNER_SECRET}": the learner types it in the editor; a secret never comes from the chat`,
        },
      ],
      configuration: OPERATIONS_QUICK_START_CONFIGURATION,
      copyFrom: OPERATIONS_QUICK_START_COPY_FROM,
      callOrder: [
        'codebook_status: confirm 3 is in profiles[].configurationVersions and the adapter you configure is ready under profiles[].prerequisites.adapters; copy instanceId.',
        'codebook_sources, then codebook_source: read the file each stop is in; copy its path, full SHA-256 and the line and column from numberedText.',
        'codebook_publish_book: publish an article whose node cites that file (one short sentence of text is enough); copy bookId, revision and nodeId.',
        'codebook_start: profile repository-browser, the configuration above with the copied values and a stable key; the answer is a receipt with a run id, not success.',
        'Poll the run resource it names while it reads preparing, until it reads ready, paused (read inspectionUri and sourceUri, then codebook_continue) or a failed state with an error code; read nextActions: it offers repository-operation while an operation is left.',
        `codebook_action ${REPOSITORY_OPERATION_ACTION}: one call per operation, each with a new key; the run takes the next declared operation in order, so a call names no index.`,
        'Read the run resource after every call; its operations[i] tell what the run did.',
        `At each pause read inspectionUri and sourceUri and ${EXPLAIN_A_STOP}. Then codebook_continue with the continueArguments of the current run resource. Send the next operation only when the run reads ready again. A stop declared with hold: "record" (API 1.43) is never paused, so do not wait for it and do not call codebook_continue for it; after the operation's result read recordedStops and the recorded observations, then explain them.`,
      ],
      receipt: {
        shape: '{ operationId, key, runUri, operationIndex, accepted: true }',
        meaning:
          'An acceptance receipt only: the run took operation operationIndex (numbered from 1). It does not say the text arrived, the option was chosen, the click happened or the page changed. Repeat the same key with the same action only after a lost response; each new key takes the next operation, so a new key never repeats one.',
      },
      progress: {
        where:
          'The run resource lists every declared operation in operations[], each as { index, kind, title, state, ack, valueCheck, effect }.',
        state:
          'not-run, sending, paused (a stop of the operation is open), done or failed. It only moves forward; done and failed are final.',
        ack: "pending or yes: the page took the input. It stays pending while a stop inside the control's input or change handler is paused.",
        valueCheck:
          'pending, passed, failed or n/a. passed: the control holds what the operation set. failed: it holds something else; the app has had the value and changed it, so the run goes on, and conditionNotes says so (a secret that the learner typed has to read back as typed: there the operation fails). n/a: a click has no value, or the control could not be read again. conditionNotes also names a number field whose limits (min, max, step) do not allow the value it holds.',
        effect:
          "pending, dispatched or after-verified: after-verified once the operation's own after conditions held. A non-last operation without its own after reads dispatched when done: Codebook sent it and no condition checked its result. For the last operation, the run-level after decides, and observed.afterVerified reads true.",
        failure:
          'After a refusal or failure the resource adds operationFailure { code, operationIndex, path, sent, sideEffects, logId }: path is the configuration field to fix, sent says whether anything reached the page, sideEffects says whether the app may have changed (unknown too when an earlier operation of the run was sent, so a rerun would repeat it), and logId matches one line in Output > Codebook.',
      },
      firstSuccess:
        'The chat knows the first operation took effect only when the run resource shows operations[0].state done with ack yes and, if you claim its result, effect after-verified. A receipt or a ready state is not that evidence. The whole flow succeeded when every operation reads done and observed.afterVerified is true.',
      stops:
        'Every stop declares afterOperation, the one-based operation from whose input on it is watched; afterOperation never decreases from one stop to the next. All stops of one operation are watched together, in the page and on the server: each pauses once, the first time its line runs, and they come in the order in which the code runs, not in the declared one. declaredIndex of a pause says which stop it is (the top-level stop is 0, additionalStops[i] is i + 1). A stop that never runs costs no other one. To see a line a second time, declare it twice: the second stop is watched once the first one was continued. The same holds for a line that the page and the server both run, with a stop for each side: declare the side first that runs it first.',
      goesOnWithout: {
        minimumApi: UNMET_DECLARATION_MINIMUM_API,
        summary: `From API ${UNMET_DECLARATION_MINIMUM_API} the run goes on without what you declared and it did not get. unmetDeclarations in the run resource holds one sentence for each; tell the learner each one. finalOutcome is then partial, and the summary of the result can still be saved.`,
        requiredValue:
          "A required value that cannot be read (a getter, a reactive store's proxy, a name the stop does not hold): the stop stays paused with its other values, and unavailableValues of its inspection says why. Explain the stop with what it has and continue. reportedByProxy lists, by index, the declared values a proxy reported for its own property; Codebook did not run its get trap.",
        after:
          'The own after of an operation before the last did not hold in 20 s: operations[i] is done with afterNotMet, and the run is ready. The operation is not sent again and its effect is not proven. Go on only when the next operation does not need that effect; otherwise stop the run. While the page or the server still stands paused, the run ends instead. A key may then have been ignored: read the handler of the app.',
        stop: 'A stop its operation did not reach in 20 s, while nothing was paused: stopsNotReached names it with the reason, the run checks the after of the operation and, after the last one, records the final screen. From API 1.84 on a stop of the entry load is named there too (afterOperation 0): one on the server once the page has loaded and has asked the app for nothing for 2 s, 20 s after the load at most, so that what an effect of the page calls there is seen too; one in the page 20 s after the load; the run is then ready, or observes its result when it declares no operation. That the line did not run is often the answer. Say only that it did not run in this time, never that it cannot run. A pause that the debugger announces while the browser or the server does not say within 20 s where it stands ends the run (The debugger announced a pause of the page, but the browser did not say …): a very busy computer can be the cause, so start one new run once it is less busy. When they say it later than usual, but within those 20 s, the time until then is left out of the other limits, such as the 20 s for the entry page to load, and a run that such a limit ends after all names the seconds that were left out. The reason of a stop that could only be watched from a continuation on names that continuation; the line may have run before it. A page stop is named there too when the page had not loaded its file: a component that only the server renders is no page stop, and the reason names the server declaration where the run may take one. A file that comes with the operation itself is watched from the first continuation after the page has loaded it. A continuation before that, as in the handler that asks for the file, gives the stop up when no other stop of the operation is left: declare such a stop after a later operation, for which the file is there from the start.',
        result:
          'The declared result (the run-level after, or the own after of the last operation) was not seen in 20 s: the run takes its last picture and reads completed with finalOutcome not-demonstrated and operationStatus Completed · declared result not seen, a continuation answers next result-not-seen, and afterNotMet of the last operation says what did not hold. The app may have refused the change, or the condition was a wrong guess. Look at the last picture (captures, phase after), tell the learner what the page shows instead, and save the summary as saveLearningSummary says. Never claim the result, and do not start again unasked. OPERATION_AFTER_NOT_MET stays for a run without operations and for one where something was still paused.',
        picture:
          'A picture the page or the Application pane delivered too late (a busy computer): captures[].error says which moment has none, and the run goes on. Without the picture of the result there is no terminalReference; saveLearningSummary then says how to write the last step.',
        refusedOperation:
          'An operation refused for its selector before anything was sent (no unique usable control, a covered one, or a key that would go to a text field): the run stays ready and operationRefused says why. Do not start a new run: call codebook_action repository-operation with a new key and correctedSelector, the selector of the control the operation is meant for; its kind, title, text, option and key stay as declared. A wrong option, a condition that already holds, a secret and a run with the saved session still end the run, and so does a text refused after its field was given the focus: the focus handlers of the app ran, so sideEffects reads unknown.',
      },
      drawnControls: {
        minimumApi: UNMET_DECLARATION_MINIMUM_API,
        rule: 'A page can lay the real check box, switch or select with opacity 0 over or under its own drawing. Name the real control, the input or select element itself: Codebook operates it, and a visible condition on it holds, when it has a box, is enabled, is not hidden by display or visibility, and a click at its middle meets it or its own label. conditionNotes says that the control itself is transparent. A transparent message is not visible, and no secret goes to a transparent field.',
      },
      recordedStops: {
        minimumApi: '1.43',
        field:
          'hold: "explain" (the default, and what a stop without the field does) or hold: "record", optional on the top-level stop and on each additionalStops entry of a version 3 configuration. A stop with afterOperation 0 refuses "record" with the field\'s path, and a version 1 or 2 configuration refuses hold as an unknown field.',
        whenToRecord:
          "Declare record for a stop inside a request that the app bounds with its own deadline or timeout, which you find by reading the code around the request on both sides: the target's own clocks keep running while a held stop waits, so a long explanation ends the request before the next stop or the result. Never declare record merely to avoid explaining; a stop in code without a deadline stays held.",
        whatHappens:
          "Codebook captures a recorded stop's observation (values, scopes, call stack and image) as for a held stop, then continues at once without the chat. The run never shows it paused; the run resource lists the zero-based declared stop indexes recorded in recordedStops, in the order in which they ran (the top-level stop is 0, additionalStops[i] is i + 1). Held and recorded stops may be mixed.",
        explaining:
          "After the operation's result, explain each recorded stop in order from its recorded observation (its values and call stack). Tell the learner that the program did not wait at a recorded stop. Live inspection at a recorded stop is not available; its recorded values are available in the saved replay's native debugger.",
        stalePause:
          'codebook_continue with the arguments of a recorded stop is refused STALE_PAUSE, and a later held stop stays paused.',
        olderCodebook:
          'Declare record only when codebook_status reports API 1.43 or later; an older Codebook refuses the field as INVALID_CONFIGURATION.',
      },
    },
    operationsDeclare: {
      anchor: 'codebook://help/repository-browser#declare-operations',
      result: RESULT_CONDITION_RULE,
      kinds: [
        'text: { kind: "text", title, selector, text } puts the whole text into a text-like input, a textarea or a number input at once: one insertion with one input event and no key events. Add typing to type it key by key (see typing). Or { kind: "text", title, selector, secret: "ask-learner" } for a secret, with no text. Exactly one of text and secret.',
        'choose: { kind: "choose", title, selector, value } selects the enabled option with that value in a native single <select>. A list that is no select element (a button that opens one) is driven with click operations: one opens it, one takes the option.',
        'click: { kind: "click", title, selector } presses the one visible enabled target at its centre, a link over several lines at the centre of one of them.',
      ],
      limits: `Up to ${REPOSITORY_OPERATION_LIMIT} operations; titles are distinct; a text or choose selector must match one visible enabled control, otherwise the operation is refused with INPUT_NOT_ACCEPTED and nothing is sent (goesOnWithout.refusedOperation says how to send it corrected). An optional after on an operation is checked before the next operation is offered. A text operation needs none for the text itself: Codebook reads it back (valueCheck), and an app that corrects or refuses it is part of the answer, never a failed operation: tell what conditionNotes says. Only the learner's secret has to read back as typed; else the operation fails with INPUT_NOT_ACCEPTED.`,
      typing: {
        minimumApi: TYPED_TEXT_MINIMUM_API,
        whenToUse:
          'For every question about what happens while somebody types: a debounce, a throttle, an autocomplete, a request that the next key cancels, a check on each key. One operation types the whole text. Never split it into several text or press operations: they are one to two seconds apart.',
        field: `Beside text: typing: { everyMs }, one key every everyMs ms (${TYPING_PACE_MIN_MS} to ${TYPING_PACE_MAX_MS}). Choose it from the source: shorter than the app's delay to have the next key arrive in time, longer to have each key work through.`,
        example: {
          kind: 'text',
          title: 'Type the search term',
          selector: '#search',
          text: 'jacket',
          typing: { everyMs: 120 },
        },
        limits: `1 to ${TYPING_CHARACTER_LIMIT} characters and ${TYPING_DURATION_LIMIT_MS / 1000} s in all, no line break or tab (press sends those keys), no secret, and no number input (CONTROL_KIND_NOT_SUPPORTED). Text is not composed with an input method (IME).`,
        events:
          'Each character is a real key press: keydown, keypress, beforeinput, input, keyup. A character without a key on a US keyboard is inserted alone, with beforeinput and input. A capital letter carries the Shift flag without a Shift key event.',
        atAStop:
          'Each stop pauses once: at the first key that reaches it, or at a timer or an answer after a key. No key is sent while a participant is paused; after your continuation the rest comes at the same pace. typedCharacters and typedSoFar of the observation say how much the page had received: say it in the explanation. The clock of the page goes on during a pause, so a timer the app had set can run right after the continuation: for a debounce, put the stop into the callback of the timer, not into the input handler.',
        progress:
          'operations[i].typedCharacters counts the characters the page received. When the field reads another text after the last key, valueCheck reads failed; when it cannot be read again (covered, disabled, replaced, or its page left), valueCheck reads n/a. conditionNotes says which, and the run goes on: say no more than it does. When the field loses the focus before the last key, the typing ends with INPUT_NOT_ACCEPTED and sent "sent".',
      },
      fieldStates:
        'In a condition\'s selector [value="…"], [checked] and [selected] ask what a form field holds now, not its HTML attribute (API 1.63), and conditionNotes in the run resource names each condition compared so. A field that reads as a secret (type password, or its name, id or autocomplete) is never compared. A condition of kind attribute reads the attribute itself, which typing does not change.',
      afterOperation:
        "Each stop (the first and every additionalStops entry) declares afterOperation, from 1 to the number of operations, never lower than the stop before it; under next-dev-webpack, afterOperation 0 on a browser stop pauses client code that runs while the entry page loads (declare it after every server stop of the entry load). Stops of different operations are armed one operation at a time, so a stop's line cannot pause the run before its turn.",
      navigation: [
        "Client-side navigation within the app's origin between operations is followed.",
        `A full document load before the last operation (a plain link or form, location.assign) is part of the path when the next operation names the page it leads to (page, next-dev-webpack and vite-dev, API ${SEVERAL_PAGES_API}; operationsSeveralPages). Otherwise it ends the run (NAVIGATION_BEFORE_LAST_OPERATION; VITE_PAGE_RELOADED in a vite-dev run): the next operation would act on another page. A load after the last operation is its result (a redirect, a sent form, the same page opened again) and is accepted: a page stop declared for that operation pauses in the new document too, so end the run with it to show what a page does when it is opened again (an operation of kind "open" does that from API ${GUARDED_VISIT_API} on). Under every other adapter a flow that loads a page in the middle needs two runs, the first ending with the operation that loads it.`,
      ],
      settleWait: `Before each operation Codebook waits for the page to be complete with no main-frame navigation for ${OPERATION_SETTLE_QUIET_MS} ms. It watches navigation events and document.readyState only; network traffic and long-lived connections do not delay it. The wait is bounded at ${SETTLE_BOUND_SECONDS} s with no override: past it the run fails with NAVIGATION_NOT_SETTLED and sends nothing more. A route that compiles slowly on first use (a Next development server compiles on demand) is the usual cause: name the page on the operation (page), which waits for it while the server compiles, or warm it in the run-level before conditions.`,
      cannotDrive:
        'A send cannot drive a multiple select, a date, range, checkbox or radio input given text, or a contenteditable element: it answers CONTROL_KIND_NOT_SUPPORTED. Use a click operation where the control takes a click (a checkbox, a radio, a custom select).',
      failedFlow:
        'After a failure that may have changed data (operationFailure reads sent "sent" or sideEffects "unknown"), tell the learner which operations the run resource shows as done, offer to save the partial replay, and do not run the flow again unless the learner asks: changes the app made are not undone.',
      savedSessionConfirmation: {
        anchor: 'codebook://help/repository-browser#saved-session-confirmation',
        when: `A version 3 run that starts with the learner's saved session (the run resource reads session saved) asks the learner once, before operation 1. The first ${REPOSITORY_OPERATION_ACTION} call opens an editor dialog listing the page (already opened with the saved session), that the run changes the app's real data and keeps the data the app already had, and each operation: a secret as (hidden), a choice by its visible label, or (chosen when sent) when the option is not on the page yet. The call waits for the answer for at most ${CONFIRMATION_WAIT_MINUTES} minutes.`,
        values:
          "The run resource reads confirmation: awaiting-learner until the learner answers (the first repository-operation shows the dialog); confirmed after Run <N> operations; declined after Cancel, a closed dialog or no answer in time; not-needed for a run without the saved session, or with the learner's setting off (then confirmationSetting reads off).",
        declined:
          "After a decline the call answers OPERATIONS_NOT_CONFIRMED with isError true. Nothing was sent, the run stays ready and the key stays unused. Every later repository-operation answers OPERATIONS_NOT_CONFIRMED at once, with no dialog, until the learner chooses Review again in the editor's Operations not confirmed notification or the saved-session status item. Tell the learner so, and never ask the learner to confirm in the chat. Read the run resource at most every 10 s for at most 5 minutes, and send the next operation (same or new key) only when confirmation reads confirmed.",
        whileAsking:
          'Another key while the dialog is open answers BUSY with reason awaiting-confirmation; the same key joins the dialog. Codebook cannot close a dialog it stopped waiting for (no answer in time, or codebook_stop); an answer to that dialog is ignored and sends nothing. If your call ends before the learner answers (a client timeout), recover by reading the run resource or by sending the same key again, never a new one.',
        fresh:
          'A run without the saved session shows no dialog: it acts on the app\'s local or seeded data without the learner\'s account, as a single click and an extension run do. A configuration that declares session: "fresh" is described in the saved-session section (codebook://help/repository-browser#set-up-a-saved-session).',
        setting:
          'The learner may turn the dialog off for unattended use with codebook.confirmSavedSessionOperations in their user settings; a workspace setting is ignored. Never change it yourself.',
        noEditor:
          'An editor that cannot show the dialog answers PREREQUISITE_MISSING and sends nothing.',
      },
    },
    operationsSeveralPages: {
      anchor: 'codebook://help/repository-browser#several-pages',
      minimumApi: SEVERAL_PAGES_API,
      whenToUse:
        'A question about a path that leads over several pages of a Next application (from signing in until the new entry stands in the list) is one run and one replay. Every moment names its page. Plan the path from the first screen to the result, then put stops where the answer is decided, on whichever page that is.',
      field:
        'page names a page of the application: its path (/orders/17) for that very page, or the route pattern (/orders/[id]) for every page of the route, for example when the path holds the number of a new record. No origin, query or fragment. An address that only a rewrite serves is no page.',
      operations: `page on an operation is the page it acts on. Codebook sends it once that page and the operation's own control stand there; it waits ${SETTLE_BOUND_SECONDS} s, and longer while the server has not answered the page (up to ${PAGE_ANSWER_LIMIT_MS / MILLISECONDS_PER_SECOND} s). Name it on the first operation of each further page. It also waits while the page before asks for the next one, so a button that both pages have is pressed on the later one; a Server Action that the page sent by itself and that is never answered keeps the operation back for those ${SETTLE_BOUND_SECONDS} s alone. A page before that React keeps in the document, hidden (Next with Cache Components), matches no selector. When the page does not come, the run ends with OPERATION_PAGE_NOT_SHOWN and the path that stands there: a form that was refused stays on its page.`,
      openingAnAddress: {
        minimumApi: GUARDED_VISIT_API,
        use: 'An operation { kind: "open", title, path } opens an address of the application, as typing it or loading the page again does (next-dev-webpack and vite-dev): it shows what a visitor gets without having signed in, or whether an entry is still there. The server runs the page once more.',
        rules:
          "path has the rules of entryPath: a path of the application, with a query if need be; never write a token or a personal link into it. The next operation names its page, since the application can answer with another one (another open needs none). As the last operation its result may stand on the page before: the conditions are read in the new page alone. An address is opened once what the page asked Next for has been answered; give the operation before it an after that shows the entry stands, since a request that the application's own code sends is not waited for. An address that shows no page (a download, an answer without a page) ends the run with OPERATION_ADDRESS_NOT_OPENED.",
      },
      guardOfAPage: {
        minimumApi: GUARDED_VISIT_API,
        stop: `Code that decides who sees a page often stands in proxy.ts (middleware.ts before Next 16); one in a layout, a page or getServerSideProps takes an ordinary server stop with page. A stop in the proxy takes participant "server", page: the address the visitor asks for, and afterOperation: the operation that leads there, often one of kind "open". In a file that the proxy imports, add runsIn: "proxy"; without it a stop in that file belongs to the code of a page. An address that no page file answers may be named too. When Next runs on Turbopack (nextBundler), the visit of the first page can be the one, from API ${ENTRY_MISS_API} on: runsIn "proxy" with afterOperation 0 and no page, in the proxy's own file too (configurationFirstPage); a line that runs once as the file is loaded pauses there with scope module, mostly in the request that Codebook makes itself (attribution preparation).`,
        place:
          "Put the stop on the line that reads what was looked up. Above the first await of the project's code the request is known. Below one, Next 13 and 14 no longer name the address: the pause then reads unconfirmed, except on a full page load. Where Next names no request at all, the line goes on, since nobody can tell whose sign-in the code holds.",
        entry:
          'An entry page that the proxy sends away starts no run. Start at the page where such a visitor lands (the sign-in page, without signInPaths) and open the guarded address as the first operation, with session "fresh": otherwise the run uses the learner\'s saved sign-in, where there is one, and the proxy lets it pass.',
        pause:
          'The pause reads execution "proxy". Codebook lets the line go on for other addresses, for prefetches and for images, and hides the cookies the code can read and their parts (from 16 characters on). page.basis route: Next\'s own server asked for the page after an action, and the browser had not; unconfirmed: another request of the page to the same address cannot be told from the visit.',
        redirects:
          "operations[i].redirects says where the application's answers sent the visit, as the browser reported it: { status, from, to }; without to it led to another site. Tell a redirect as observed only from there, and never from the source alone.",
        configuration: GUARDED_VISIT_CONFIGURATION,
        configurationFirstPage: FIRST_VISIT_CONFIGURATION,
      },
      stops: [
        'page on a stop (the first one and additionalStops, afterOperation 1 or more, next-dev-webpack only) is the page whose code holds it. A stop of the entry page needs none.',
        'participant "browser" for a client component, a hook and an event handler; participant "server" for a server component, a server action, getServerSideProps and getStaticProps. A server action belongs to the page whose form sends it. The page that the action leads to is a page of its own.',
        'Next compiles a page when it is first opened, so Codebook finds the line then: cite the whole function around a stop, since the debugger may pause on a later line than the one you name (return ( pauses on the first element).',
        'A line that runs for another page first (a component that two pages share) is let go on. A stop in a route handler or an API route needs no page.',
        'Declare the stops in the order of the operations. The stops of one operation are shown in the order in which they run, whatever the declared one. One line of a later page takes one stop for each operation, in the browser or on the server.',
      ],
      configuration: SEVERAL_PAGES_CONFIGURATION,
      copyFrom:
        'Every value is a placeholder: take them as operationsQuickStart.copyFrom says. The article of the book cites the code of every stop; anchorIndex names the citation of each.',
      pauses:
        'page of a pause: { path, route, basis }. address: the browser showed the page. navigation: the page was on its way there, and the browser did not show it yet. route: Next rendered this route on the server. unconfirmed: Codebook could not tell which page the code ran for; say so and never name the page as certain. page of operations[i] is the path that stood in the browser when the input was sent; resultPage is the path in the picture of the result.',
      anotherSite: {
        minimumApi: OTHER_SITE_API,
        use: `The path may lead over another site that leads back by itself, such as a sign-in service that already knows the visitor. Name the page of the next operation, or open an address with it: Codebook waits up to ${SETTLE_BOUND_SECONDS} s for the application, and after the last operation up to ${RESULT_BOUND_SECONDS} s for the result. Nothing is sent there, and no picture, address or text of it stands in the recording: the replay has an unrecorded gap.`,
        session:
          'Only the saved session is known there. Leave out session: "fresh", a packageRoot below the root (such a run uses no saved session), and signInPaths when the path leads over the sign-in page. Begin where the control for it stands: the saved session may be signed in to the application already, and then a sign-out comes first. A test account of that service, never a real one.',
        callback:
          "A stop in the code that the other site leads back to (a route handler, a page's code, the API server) can pause before the browser shows the application again; its picture then says so. Every value of that request is hidden, from 16 characters on. What the code gets in exchange, such as a token, is a new value and stays readable.",
        result:
          'A pause without a picture makes the run end as partial. That is no fault of the application or of the run.',
        ends: 'OPERATION_PAGE_NOT_SHOWN says when the page did not come back, and what the learner can do; ask before a new run, and after a second one like it stop and tell the learner. A site that stops the debugger by itself ends the run.',
      },
      limits: `Up to ${REPOSITORY_OPERATION_LIMIT} operations.`,
    },
    operationsPress: {
      anchor: 'codebook://help/repository-browser#press',
      summary: `A press operation sends one keyboard key (optionally with Control, Alt, Shift or Meta) to the page, for a screen or menu that only a key opens. It needs codebook_status to report API ${PRESS_MINIMUM_API} or later: compare the number after the dot as a whole number (1.40 is later than ${PRESS_MINIMUM_API}); on an older API say press is not available and tell the learner to update Codebook; never fall back to version 2 for a keyboard-only screen, because version 2 cannot send a key.`,
      choosing: [
        'Prefer entryPath for a screen that has its own URL (and is not a sign-in path).',
        'Then a click operation on a visible link or button.',
        'Use press only for UI that only a key opens.',
      ],
      findingTheKey: [
        "Read the app's own source; never guess a key. Look for key listeners: keydown, keyup, keypress, onKeyDown, hotkey helpers and accelerator tables.",
        'Read which event property the handler tests (key, code, keyCode, or modifier flags such as ctrlKey and metaKey), its guards (for example it ignores keys while an input has focus), and its target (document, window or one element).',
        'If you find no handler, tell the learner so and do not press a guessed key.',
      ],
      declaration: {
        shape:
          '{ kind: "press", title, key, selector?, after } inside operations; the title is distinct like every operation title.',
        example: OPERATIONS_PRESS_EXAMPLE,
        exampleNote:
          'The example is neutral: replace the title, the key and the after selector with what you read in the app. It is not part of the quick-start configuration.',
        key: 'key is the keyboard key and has nothing to do with the idempotency key argument of codebook_start and codebook_action.',
      },
      keyGrammar: [
        'Modifiers are Control, Alt, Shift and Meta, each at most once and in any order, each followed by +; then exactly one key. Codebook sends them in the order Control, Alt, Shift, Meta and shows that canonical spelling everywhere.',
        'The key is one ASCII character from ! to ~ except +, or a name: Enter, Escape, Tab, Backspace, Delete, Space, Plus, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, PageUp, PageDown, F1 to F12. A trailing + after a modifier is the plus key (Control++ is Control+Plus); a bare + is refused, write Plus.',
        'Aliases are refused, not accepted: the INVALID_CONFIGURATION cause names the canonical spelling (Ctrl, Cmd, Command, Option, Esc, Return, Del, Up, Down, Left, Right and a literal space).',
        'Codebook sends what a US-layout keyboard sends. A lowercase letter or a digit sends key as written. An uppercase letter alone and a shifted symbol alone (for example ? or !) are sent with Shift, key as written and code of the unshifted US key. An uppercase letter or a shifted symbol together with Control, Alt or Meta is refused: write the unshifted key and add Shift when the handler needs it.',
        'Platform shortcuts: an app may accept Control on one system and Meta on macOS (ctrlKey || metaKey, or a mod helper); declare the modifier the handler accepts on this machine.',
      ],
      pageSees:
        'The page sees key, code, keyCode and which of a US layout and the four modifier flags, as one keydown, a keypress only for a printable key or Enter without Control, Alt or Meta, and one keyup. Read which of them the handler tests.',
      focus: [
        'Omit selector to send the key to the page: it goes to the element that has focus, and the page-level listeners see it.',
        'Name selector to send it to that control: Codebook focuses it first. It must match one visible enabled focusable element in the top document.',
        "A declared selector that does not match exactly one visible enabled element (outside [inert], on the application's origin) is INPUT_NOT_ACCEPTED at operations[i].selector with no reason: fix the selector.",
        'A key never goes to a secret control, and without a selector it never goes to a text-entry control, where it would be typed (see the refusals table).',
        'Focusing the declared selector runs the app\'s own focus handlers, so a refusal after that step (for example press-after-already-holds) still sent no key, with sent "not-sent", but reports sideEffects "unknown": ask the learner before starting a new run.',
      ],
      afterRequired:
        "A press that is not the last operation must declare its own after: a condition only the opened UI satisfies, derived from the app's own source. Omitting it is INVALID_CONFIGURATION at start, naming operations[i].after. For the last press the run-level after applies. A condition that already holds before the key proves nothing, and the press is refused with press-after-already-holds.",
      ignoredKey:
        "A press whose after does not hold (operations[i].afterNotMet) means the page did not show the effect (wrong key, focus elsewhere, a handler that tests another property, a handler guard): re-read the handler and fix the press, not the operation after it. A pause that begins between Codebook's check and the key can lose the key; after is the proof that the key worked.",
      refusals: {
        anchor: 'codebook://help/repository-browser#press-refusals',
        code: 'INPUT_NOT_ACCEPTED',
        sent: 'not-sent',
        meaning:
          'Each refusal is an INPUT_NOT_ACCEPTED error with sent "not-sent". operationFailure.reason is one of the reasons below and operationFailure.path is the field to fix; when another selector settles it, both stand in operationRefused instead and the run stays ready for the corrected operation (API 1.68, goesOnWithout.refusedOperation). The message names the element by tag, type, id and name only, never a value or text.',
        reasons: Object.fromEntries(
          OPERATION_PRESS_REASONS.map((reason) => [
            reason,
            PRESS_REFUSAL_ROWS[reason],
          ]),
        ),
        pausedPage: `A press that meets a paused page waits up to ${REPOSITORY_ADAPTER_PAUSE_LIMIT_MS / MILLISECONDS_PER_SECOND} s for a pause that ends by itself, and then looks again at the element that has the focus and at the after conditions of the press. On a page that stays paused it fails with RUN_FAILED_UNEXPECTEDLY, sent "not-sent", and a message that names the page as paused at the press.`,
      },
      recovery:
        'An invalid declaration (rejected at start, nothing sent) is repaired with one corrected codebook_start. While the run resource shows operationRefused, send the operation corrected in the same run. After another refusal or a failure once earlier operations were sent, sideEffects reads unknown: tell the learner what ran and the exact fix, and run the flow again only when the learner asks.',
      limits: [
        `One key per press operation, within the ${REPOSITORY_OPERATION_LIMIT}-operation limit.`,
        'Page only: not an operating-system, browser or editor shortcut, and not a browser-native popup such as an open select list (use choose or click).',
        'A text field that receives the key types it.',
        'A login form whose only submit is Enter inside the password field cannot be driven, because a key never goes to a secret control.',
        "A stop inside the target's own focus handler is not attributed to the press.",
        "A pause that begins after Codebook's last check and before the key-up reaches the page drops the release; nothing can detect it, and after proves the key's effect, not the release. Only an app that tracks held keys is affected.",
        'A key-up sent after a navigation lands in the new document.',
      ],
      olderCodebook: `Before API ${PRESS_MINIMUM_API}, a configuration with kind "press" fails with INVALID_CONFIGURATION naming operations[i].kind, so check the API version first. A run that declares a press is saved as study format 21, ${PAGE_REQUESTS_FORMAT_CLAUSE}, whatever else it declares, and an older Codebook lists it as saved by a newer Codebook and keeps it.`,
    },
    operationsSecrets: {
      anchor: 'codebook://help/repository-browser#secrets-and-masking',
      askLearner: `A text operation declared secret: "${ASK_LEARNER_SECRET}" asks the learner. When you send that operation, the editor shows a masked input box titled with the repository and the operation title, and the call waits for the answer; the value goes straight into the page and is never in the chat, the configuration, a receipt or a resource. The box refuses a secret shorter than ${SECRET_FRAME_VALUE_COPY_MIN_CHARS} characters and stays open, so tell the learner to use a test account password of that length or more. If the learner dismisses the box, leaves it empty or does not answer in time, the call answers OPERATIONS_NOT_CONFIRMED, nothing is sent and the run stays ready: tell the learner what the question was for and ask whether to try again.`,
      neverFromChat:
        'A control that reads as a secret (type password, or a name, id or autocomplete such as current-password, new-password or one-time-code) never receives text from the chat: a text operation with text into it answers SECRET_INPUT_FROM_CHAT and sends nothing. A secret select answers SECRET_INPUT_VISIBLE. Never put a secret in the configuration, the chat or an article.',
      passwordInputOnly:
        'An ask-learner secret goes only into an <input type="password">, which the browser draws as dots; into any other control the operation answers SECRET_INPUT_VISIBLE.',
      masked: [
        `In version 1 and 2 runs, prepared text (initialInputs, and a chrome-extension click's inputs) typed into a secret control reads [masked] in the manifest, the run resource, the saved study and the configuration hash; every prepared text reads [pending] in the run resource until its control is resolved. The page still receives the real text. A prepared secret text into an input of type password is armed on the frame gate with its value before it is typed; one shorter than ${SECRET_FRAME_VALUE_COPY_MIN_CHARS} characters cannot be told from page text, so the run fails with SECRET_INPUT_VISIBLE and sends nothing: use a test password of that length or more. This changes what a version 1 or 2 run served before API 1.14.`,
        'A value the learner typed for an ask-learner operation is masked wherever Codebook writes or serves run data: inspection values, debugger previews and recorded snapshots, errors, logs, tool results and saved studies.',
        'A masked value can be a non-secret value of a secret shape (a Cookie-header string of display preferences, an Authorization-shaped string, a URL whose query holds a code), and you never repeat a credential-like value in the chat, in an explanation or in a learning summary, even when one appears unmasked in a captured value.',
      ],
      frames: `Recorded frames and screenshots show what the browser draws. Codebook relies on the browser drawing a password as dots: once a secret was sent, a frame is kept only while Codebook can verify that the page shows the secret nowhere (the control is still a password input, no other plain control on screen holds the value, and the rendered text, the element attributes (CSS attr() content, tooltips) and canvas text calls (fillText, strokeText) hold no new copy of it), and a frame in any window where that cannot be verified is dropped, which the replay shows as an unrecorded gap. A sign-in form that leaves the page after its submit, a re-render that puts another password input in its place, and a new page after a full navigation show nothing and keep recording. While the page waits for the server's answer to a form or a link that loads a new page (the server can stand at a stop meanwhile), the browser answers no check: images of that time are withheld, a stop keeps its source and values, and the run goes on. If the page shows the secret, or the check cannot answer at another time, capture stops for the rest of the run and the run fails with SECRET_BECAME_VISIBLE. Not checked: WebGL, drawImage of pre-rendered images, CSS content with a literal string in a stylesheet the page builds, closed shadow roots, canvas text a frame's document drew before the check first reached it or drew on a page that keeps its canvas text methods from being replaced, and a value shown and removed again within a single paint. The content of a frame from another origin (a captcha, a payment field, a sign-in widget) cannot be read, so once a secret was sent every image in which such a frame is drawn on screen is withheld: a recorded frame becomes an unrecorded gap, and a stop or result image reads captures[].status withheld with withheldReason cross-origin-frame while the stop's source and values are kept. A withheld image never fails the run; the run goes on, ends partial and counts withheld images in withheldImages. A browser stop that pauses right after the previous stop's continue, in the same render, may leave the paused page unable to draw its image: its capture then reads captures[].status failed with the reason "${STOP_IMAGE_UNAVAILABLE_TEXT}", the observation has no imageUri, and the run has not failed: the stop keeps its source and values, can be explained and continued, and the run ends partial. A server stop whose page draws no image within the same bound while the server is paused reads captures[].status failed with the reason "${SERVER_STOP_IMAGE_UNAVAILABLE_TEXT}" and keeps its source and values the same way. From API 1.50 Codebook then reads the page's paint entries, in an isolated world of the main frame's document when the server paused (in the entry load, the document the entry's own navigation named, also when the browser reports that document's commit only after the pause): when that document had drawn nothing yet (a server stop that pauses after the requested page's document committed and before the browser drew anything of it, such as a server that sent the headers or the head and then paused, in the entry load or after an operation that loads a page), the capture reads captures[].status absent with the reason "${SERVER_STOP_PAGE_NOT_DRAWN_TEXT}", the observation carries pageDrawn: false, the stop owes no image, and the run's outcome is what its other evidence makes it; a study that holds such a stop is saved as format ${PAGE_NOT_DRAWN_STUDY_VERSION}, which Codebook 0.2.165.0 and older list as saved by a newer Codebook. A stop that holds the page's response before its document commits has no document of the requested page to read when the server pauses, so its image stays failed, as it does when the page had drawn, the read fails or another document committed after the server paused. A frame from another origin that draws nothing (display none, visibility hidden, opacity 0, zero size or outside the viewport) withholds nothing, and the Application view still shows the page live. A secret shorter than ${SECRET_FRAME_VALUE_COPY_MIN_CHARS} characters cannot be told from ordinary page text, so none reaches this check: the ask-learner box refuses it and stays open, and a version 1 or 2 prepared one for an input of type password fails with SECRET_INPUT_VISIBLE before it is typed.`,
      limits:
        'Other secrets are masked by name and by format only: a session token, or a secret copied into a plainly named variable or printed as ordinary text, can stay visible in a captured value. Use a local test account, never a real one, for any flow that signs in.',
      internals: `A recorded snapshot (the values a saved replay shows in the native debugger) keeps the stop's values and their object, array, Map, Set and Proxy members, but not a function's members or a prototype chain (${REPLAY_DEBUG_ENGINE_INTERNAL_NAMES.join(', ')}): such an entry keeps its preview and reads "${REPLAY_DEBUG_INTERNALS_NOT_RECORDED}" Never present those members as observed values.`,
    },
    operationsErrorCodes: {
      anchor: 'codebook://help/repository-browser#error-codes',
      codes: Object.fromEntries(
        OPERATIONS_ERROR_CODES.map((code) => [
          code,
          {
            anchor: `codebook://help/repository-browser#${code}`,
            audience: operationsAudienceOf(code),
            recovery: ERROR_RECOVERY[code],
          },
        ]),
      ),
    },
  }
}
