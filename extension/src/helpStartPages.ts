import {
  DEV_SERVER_LOOK_UP,
  LARAVEL_ADAPTER,
  RECORDING_STOPS_AND_VALUES_API,
  REPOSITORY_BROWSER_PROFILE,
  RESULT_CONDITION_RULE,
  RUST_CARGO_OPTIONS_API,
  SERVER_REQUESTS_API,
  START_OPTIONS_API,
} from './constants'
import { EXTENSION_PAGE_SIZE_RULE, PAGE_SIZE_RULE } from './pageSizeHelp'

/** A passage of a help, given whole on a start page: a section by its path, or the one entry of a list section that begins with the words given. A passage that names no entry, or more than one, is an error, so a text that is reworded or moved never leaves its start page unseen. */
export type HelpPassage = {
  /** The section, its steps parted by dots (`quickStart.callOrder`). */
  from: string
  /** How the entry of that list begins. */
  beginning?: string
}

/** What stands on a start page: a sentence that belongs to several pages, or a passage of the profile's own help. */
type StartPageText = string | HelpPassage

/** What a profile's start page is made of. Its texts stay in the help they come from; only what several pages share, or what no help says, is written here. */
export type HelpStartPage = {
  /** Which question the profile, or the adapter, answers. */
  chooseWhen: string
  /** The path of the complete example in the help. */
  example: string
  /** What to change in the example for the profile's other runners; without it the example's adapter fits every run of the profile. */
  exampleChanges?: string
  /** Set when the example is the configuration alone, which the page completes to a whole `codebook_start` of this profile; the page names it, since a help can stand for one adapter of a profile. */
  completes?: { profile: string }
  /** What refuses a start or a stop most often. */
  rules: readonly StartPageText[]
  /** What the learner hears, or is asked, before the start, because the run then does it for real. The references of the skill, which hold the same duties, are read once the run has started. */
  tellTheLearnerFirst: readonly StartPageText[]
  /** The calls from here to the first stop. */
  callsToFirstStop: readonly StartPageText[]
}

/** How every stop is cited, said on each start page, because a publication with a learningItemId is refused. The article ties a stop to one version of its source; it is no text for the learner, so a chat is told that one sentence is enough. */
const ARTICLE_RULE =
  "Publish the article before the start: codebook_publish_book with one node whose anchors cite the code of every stop (path, hash, startLine, endLine), expectedRevision 0 for a new bookId, and no learningItemId. It only ties the stops to this source: one sentence of text is enough. anchorIndex is the place of a stop's anchor in that node, from 0; the stop's line lies inside that anchor's lines and its hash is the one codebook_source answered."

/** How a chat reads source without a file in between: an editor hands a longer answer to the chat as a file, of which it reads the start only. */
const SOURCE_RANGE_RULE =
  "Find the code with your own search, then ask codebook_source for that range with startLine and endLine. path, hash and lineCount stay the whole file's. A whole file of more than about 200 lines does not fit one answer."

/** Which of a run's two lists of events a saved step cites: the first save of a native run was refused because the chat took the numbers it had read during the run. */
const CITED_EVENTS_RULE =
  "When you save after the run, take each step's sequence from citableEvents at the run's historyUri (for output from its /events), never from the run's eventsUri: they count differently."

/** Which values a JavaScript debugger reads without running code. */
const INSPECTION_RULE =
  'Inspect a variable or a plain property that holds its value before the line runs. A getter, a call or a Map size is no such value: declare it with required: false or choose another.'

/** The same for a server, a script or a test in Node: their stops read a value as the debugger's Variables view does, which runs a getter once ({@link inspectNodeTestVariables}). */
const NODE_INSPECTION_RULE =
  'Inspect a variable or a property set before the line runs; no call. A getter on the path runs once, as when you expand it in the debugger: declare one that may fail with required: false.'

/** Makes a chat look for the options of Node that the project's own command gives a server or a script; what may be declared stands in the section. @example nodeOptionsLookUp('node-server') // names codebook://help/node-server/nodeOptions */
function nodeOptionsLookUp(profile: 'node-server' | 'node-script'): string {
  return `When the project's own command gives Node options before the file (--import, --conditions, another flag) or starts a .ts file with plain node, read codebook://help/${profile}/nodeOptions: nodeOptions, and loader "node", say the same here (API ${START_OPTIONS_API}).`
}

/** Makes a chat look for the fields that let one run show what a plain request cannot; the section holds their rules. */
const SERVER_REQUESTS_LOOK_UP = `When the answer turns on a header (Accept-Language, If-None-Match, Origin), a variable the server reads, a second request beside a stream, or one that needs an earlier one's cookie, token or id (create, then read it), declare request.headers, env or additionalRequests (API ${SERVER_REQUESTS_API}; an id ${RECORDING_STOPS_AND_VALUES_API}): read codebook://help/node-server/requests first.`

/** Makes a chat look for the stop that does not hold the server, before its first run fails only because a stop held it; when to use it stands in the section. */
const RECORDING_STOP_LOOK_UP = `When the source limits the work around a stop in time (AbortSignal.timeout, statement_timeout, a transaction), declare hold: "record" on it (API ${RECORDING_STOPS_AND_VALUES_API}): see codebook://help/node-server/recordedStops.`

/** The same for a test of Node's own runner, in few words: the first page of the node-test help has little room left. */
const TEST_NODE_OPTIONS_LOOK_UP =
  "For Node options beside --test in the project's own command (--import, --conditions, module mocks), read codebook://help/node-test/nodeNative/nodeOptions."

/** How a browser run finds its controls and its stops and proves its result: the choices that most often failed a start or lost a run. */
const BROWSER_PLACE_RULES = [
  `Read each selector in the source of the page the run opens, or in that page as rendered, never from a library's defaults, and write it in the browser's own CSS: :has-text() and other Playwright pseudos fail. ${PAGE_SIZE_RULE}`,
  "Put a stop on a statement that the action reaches: in the handler's body or, when a library owns the click, in the component's render that runs again after the state change. A JSX attribute or a declaration alone binds nothing.",
  RESULT_CONDITION_RULE,
] as const

/** Makes a chat look for the way the project's own command calls Cargo; what may be declared stands in the section. @example rustCargoLookUp('rust-bin') // names codebook://help/rust-bin/cargo */
function rustCargoLookUp(profile: 'rust-test' | 'rust-bin'): string {
  const [example, field] =
    profile === 'rust-bin' ? [', runs an example', ', example'] : ['', '']
  return `When the code's Cargo workspace is a folder below the root, or the project's command names features${example}, read codebook://help/${profile}/cargo: cargoFolder, features, allFeatures, noDefaultFeatures${field} (API ${RUST_CARGO_OPTIONS_API}).`
}

/** Who arranges the editor for a run whose panes a chat used to open itself: the Study then stood on Overview as a third column beside the run. */
const PANES_RULE =
  'codebook_start arranges the panes of its run by itself: call neither codebook_presentation nor codebook_open_book for it.'

/** What a run on the checked-out library does before the Example starts. */
const LIBRARY_BUILD_DUTY =
  "With library: a build runs first, with the project's own build scripts, and the editor asks the learner to confirm it."

/** What the clicks and inputs of a browser run do, whatever its adapter. */
const BROWSER_DUTIES = [
  'Which page opens and which clicks and inputs you will perform. They are real: they can change data in the services the app is configured for. With their saved session the editor asks the learner once to confirm the operations, unless their setting codebook.confirmSavedSessionOperations is off; without it nothing asks before them.',
  'For a sign-in: ask which account, its non-secret fields only. The learner types the password into the box Codebook shows in the editor, never into the chat.',
] as const

/** What starting the repository's own API beside the page does. */
const API_SERVER_DUTY =
  "With apiServer: Codebook starts the API's entry with node (a TypeScript entry through the repository's own tsx); the API listens where its own code listens and uses the repository's configured services, a database for example, and the operations can change its data."

/** The start page of each profile that has one, and of each browser adapter under the section that is its quick start; {@link readHelpPage} composes them. A profile without an entry answers its help folded to fit ({@link foldToFit}). */
export const HELP_START_PAGES: Readonly<Record<string, HelpStartPage>> = {
  'node-test': {
    chooseWhen:
      'A question about a JavaScript or TypeScript test of this repository, or about library behavior such a test exercises. A stop in the test file shows what the test sees; one in the source the test calls shows why. The runner decides the adapter: bun:test, node:test, Vitest (vp test included), Jest or Mocha. A test file that Node runs by itself (tape, uvu, tap, plain assert) belongs to the profile node-script (section otherRunners).',
    example: 'example',
    exampleChanges:
      'This one is for Vitest. For bun:test write adapter "bun-test", for node:test adapter "node-native", for Jest adapter "jest", for Mocha adapter "mocha"; the other fields stay (sections bunTest, nodeNative, jest, mocha).',
    rules: [
      { from: 'entry' },
      ARTICLE_RULE,
      { from: 'testSelection' },
      TEST_NODE_OPTIONS_LOOK_UP,
      PANES_RULE,
      NODE_INSPECTION_RULE,
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      'Which test runs, and that it does whatever its code does.',
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: 'codebook_sources, then' },
      { from: 'walkthrough', beginning: 'codebook_publish_book:' },
      { from: 'walkthrough', beginning: 'codebook_start with' },
      { from: 'walkthrough', beginning: 'Read the run until participants' },
      { from: 'walkthrough', beginning: 'At each stop read' },
    ],
  },
  'node-server': {
    chooseWhen:
      "One request to this repository's own Node or Bun HTTP server, or several, asked with no screen.",
    example: 'samples.minimalGet',
    exampleChanges:
      'This one is for Node. For a server that Bun runs add loader: "bun" (section bun).',
    rules: [
      { from: 'entry' },
      ARTICLE_RULE,
      { from: 'supportedShape', beginning: 'The entry is a' },
      { from: 'supportedShape', beginning: 'No watch mode' },
      nodeOptionsLookUp('node-server'),
      SERVER_REQUESTS_LOOK_UP,
      RECORDING_STOP_LOOK_UP,
      NODE_INSPECTION_RULE,
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      "Before a request that changes data (POST, PUT, PATCH or DELETE): its method and path, that the server uses the repository's configured database, and that the learner confirms it in the editor's dialog, which the chat cannot answer.",
      "For a path behind sign-in: ask which account, its non-secret fields only. The learner types the password into Codebook's own box in the editor, never into the chat.",
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: 'codebook_sources, then' },
      { from: 'walkthrough', beginning: 'codebook_publish_book:' },
      { from: 'walkthrough', beginning: 'codebook_start with' },
      { from: 'walkthrough', beginning: 'Read the run with' },
      { from: 'walkthrough', beginning: 'codebook_action with' },
      { from: 'walkthrough', beginning: 'Read the run until its state' },
    ],
  },
  'node-script': {
    chooseWhen:
      'What a script of this repository does when Node or Bun runs it once: a package.json script, a test file that Node runs by itself (tape, uvu, tap, plain assert), or a file the learner names.',
    example: 'samples.esModuleEntry',
    exampleChanges:
      'This one is for a JavaScript file on Node. A TypeScript entry runs through tsx, or on Node alone with loader: "node"; a script that Bun runs needs loader: "bun".',
    rules: [
      { from: 'scriptSelection' },
      nodeOptionsLookUp('node-script'),
      { from: 'entry' },
      ARTICLE_RULE,
      NODE_INSPECTION_RULE,
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      { from: 'walkthrough', beginning: 'Tell the learner which script' },
      'Name its arguments too, and Bun when loader is bun. The chat cannot answer the dialog.',
      LIBRARY_BUILD_DUTY,
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: 'codebook_sources, then' },
      { from: 'walkthrough', beginning: 'codebook_publish_book:' },
      { from: 'walkthrough', beginning: 'codebook_start with' },
      { from: 'walkthrough', beginning: 'Read the run with' },
      { from: 'walkthrough', beginning: 'At each pause read' },
    ],
  },
  'rust-test': {
    chooseWhen:
      'A question about a Rust test of a Cargo workspace, or about what Rust code does when a test calls it. A stop in the test shows what the test sees; one in the function it calls shows why.',
    example: 'configurationExample',
    completes: { profile: 'rust-test' },
    rules: [
      rustCargoLookUp('rust-test'),
      ARTICLE_RULE,
      { from: 'stops', beginning: 'A stop belongs to its line' },
      { from: 'stops', beginning: 'A line the compiled test holds no code' },
      { from: 'stops', beginning: 'Require a value that exists' },
      { from: 'stops', beginning: 'A value is masked by its name' },
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      'Which test Cargo will compile and run, that a first build can take minutes, and that the test does whatever its code does.',
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: '2. Call' },
      { from: 'walkthrough', beginning: '3. Read the run' },
      { from: 'walkthrough', beginning: '4. At a pause' },
    ],
  },
  'rust-bin': {
    chooseWhen:
      'What a binary or an example of a Cargo workspace (cargo run) does with its arguments.',
    example: 'configurationExample',
    completes: { profile: 'rust-bin' },
    rules: [
      rustCargoLookUp('rust-bin'),
      ARTICLE_RULE,
      { from: 'stops', beginning: 'Put stops on executable' },
      { from: 'stops', beginning: 'Each declared line' },
      { from: 'stops', beginning: 'Unbound stops refuse' },
      { from: 'confirmation' },
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      'Which Cargo package, binary, working directory (cwd) and arguments will run, that a first build can take minutes, and that the editor asks them to confirm one run (Run once or Cancel) before anything is built, because build scripts and the binary do their real effects. The chat cannot answer that dialog.',
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: '1. Read' },
      { from: 'walkthrough', beginning: '2. Call' },
      { from: 'walkthrough', beginning: '3. Read the run' },
      { from: 'walkthrough', beginning: '4. At each' },
    ],
  },
  'swift-test': {
    chooseWhen:
      'A question about a Swift test, or about what Swift code does when a test calls it: a test of a Swift package (swift test, with XCTest or Swift Testing), or of a program that a script builds with swiftc.',
    example: 'configurationExample',
    exampleChanges:
      'This one is for a package. For a test of a program that a script of the repository builds with swiftc take commandExample instead, and read the sections command and test first.',
    completes: { profile: 'swift-test' },
    rules: [
      { from: 'package' },
      ARTICLE_RULE,
      { from: 'stops' },
      { from: 'confirmation' },
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      'That the editor will ask them to confirm, and what then runs with its real effects: the build of the package and this one test, or the script up to its build and all tests of the program. A first build can take minutes.',
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: '1. Read' },
      { from: 'walkthrough', beginning: '2. Call' },
      { from: 'walkthrough', beginning: '3. Read the run' },
      { from: 'walkthrough', beginning: '4. At each' },
    ],
  },
  'bash-script': {
    chooseWhen:
      'What a Bash script of this repository does with its arguments, or what a function of it does, also one in a file it sources.',
    example: 'configurationExample',
    completes: { profile: 'bash-script' },
    rules: [
      { from: 'refusedScripts' },
      ARTICLE_RULE,
      { from: 'stops', beginning: 'Put a stop on the line' },
      { from: 'stops', beginning: 'Lines inside a' },
      { from: 'stops', beginning: 'Once the script has set a trap handler' },
      { from: 'values', beginning: 'Inspect a name' },
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      'Which script runs, in which folder and with which arguments, and what it changes with them: it does whatever it does from a terminal, also to files, databases and remote services. The editor will ask them to confirm, and the chat cannot answer that dialog.',
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: '1. Read' },
      { from: 'walkthrough', beginning: '2. Call' },
      { from: 'walkthrough', beginning: '3. Read the run' },
      { from: 'walkthrough', beginning: '4. At each' },
    ],
  },
  'php-test': {
    chooseWhen:
      'What PHP code of this repository does, through one of its tests (PHPUnit or Pest).',
    example: 'configurationExample',
    exampleChanges:
      'This one is for PHPUnit. In a project that uses Pest write adapter "pest", and for a test written with it() or test() its title as testName; the other fields stay (section test).',
    completes: { profile: 'php-test' },
    rules: [
      { from: 'test', beginning: 'Name the test by' },
      { from: 'test', beginning: 'Where several tests of a Pest file' },
      { from: 'test', beginning: '`packageRoot` is the folder' },
      { from: 'test', beginning: 'Not supported in this version' },
      ARTICLE_RULE,
      { from: 'stops', beginning: 'Put a stop on a line' },
      { from: 'values', beginning: 'Values are read before' },
      { from: 'values', beginning: 'Inspect `$sum`' },
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      'Which test runs, with all its data sets, and what it changes: it may write logs, cache files, and rows of the database that phpunit.xml and .env.testing name. The editor will ask them to confirm, and the chat cannot answer that dialog. If the editor is closed by force, the test may run on, and can end in the middle.',
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: '1. Read' },
      { from: 'walkthrough', beginning: '2. Call' },
      { from: 'walkthrough', beginning: '3. Read the run' },
      { from: 'walkthrough', beginning: '4. At each' },
    ],
  },
  'chrome-extension': {
    chooseWhen:
      "A question about this repository's own Manifest V3 Chrome extension: its popup, one of its pages, its service worker, a content script, or its own Node server beside them.",
    example: 'quickStart.example',
    exampleChanges:
      'This one is for a folder with a manifest.json. When a build writes the extension, take adapter "project-build" with its script and folder (section projectBuild), or adapter "wxt-build" for a WXT project (section wxtBuild), with the project\'s folder as extensionRoot and stops in its source files. For its server: apiServer (section apiServer).',
    rules: [
      { from: 'stopRules', beginning: 'A page stop must' },
      { from: 'stopRules', beginning: 'A service-worker stop must' },
      { from: 'stopRules', beginning: 'afterClick' },
      { from: 'stopRules', beginning: 'The opening is how' },
      { from: 'stopRules', beginning: 'chrome.runtime.onInstalled' },
      { from: 'stopRules', beginning: 'No content scripts with world' },
      EXTENSION_PAGE_SIZE_RULE,
      ARTICLE_RULE,
      SOURCE_RANGE_RULE,
      CITED_EVENTS_RULE,
    ],
    tellTheLearnerFirst: [
      'When the repository holds several extensions that fit: ask which one, once.',
      'Which extension and surface will run, which actions you will perform, and which part of the question cannot run.',
      { from: 'disclosures.testProfile' },
      'The extension may reach the hosts its manifest declares. The run is recorded, so it can be saved as a learning replay.',
      { from: 'disclosures.acknowledgedPermissions' },
      "With an adapter that builds: the project's own build script, or its WXT config, modules and Vite plugins, runs in the external Node before Chrome starts, and writes where it always does.",
    ],
    callsToFirstStop: [
      { from: 'quickStart.callOrder', beginning: 'codebook_sources, then' },
      { from: 'quickStart.callOrder', beginning: 'codebook_start with' },
      { from: 'quickStart.callOrder', beginning: 'codebook_action with' },
      { from: 'quickStart.callOrder', beginning: 'Read the run resource' },
    ],
  },
  [LARAVEL_ADAPTER]: {
    chooseWhen:
      "A question about a page of a Laravel application (a folder with artisan): what happens between a press and the changed page, in the page's code and in the PHP behind it. PHP code that a test of the project reaches, asked with no page in the question, belongs to the profile php-test.",
    example: 'configurationExample',
    completes: { profile: REPOSITORY_BROWSER_PROFILE },
    rules: [
      ARTICLE_RULE,
      PANES_RULE,
      { from: 'stops', beginning: 'For one press declare' },
      { from: 'stops', beginning: 'An Inertia' },
      { from: 'stops', beginning: "Take a line of the controller's" },
      { from: 'stops', beginning: 'Put a stop in PHP' },
      ...BROWSER_PLACE_RULES,
      { from: 'operations', beginning: 'Only the last operation' },
      { from: 'values', beginning: 'Name a value of PHP' },
      { from: 'values', beginning: 'Values are read before' },
      { from: 'savedSession', beginning: 'Most pages of an application' },
      'When the question reaches a queued job, a mail or a notification, read codebook://help/laravel-dev/servers: phpServer.env runs it inside the request.',
      SOURCE_RANGE_RULE,
    ],
    tellTheLearnerFirst: [
      ...BROWSER_DUTIES,
      'That the editor asks them whether to start the application, which the chat cannot answer, and that Codebook starts it against the database of its .env file: what the page saves there stays.',
      'Where its pages use Vite: that their own Vite dev server for this project has to be stopped for the run.',
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: 'Find the route' },
      { from: 'walkthrough', beginning: 'Tell the learner what' },
      { from: 'walkthrough', beginning: 'Read the run resource' },
      { from: 'walkthrough', beginning: 'Send each operation' },
      { from: 'walkthrough', beginning: 'At each pause' },
    ],
  },
  [REPOSITORY_BROWSER_PROFILE]: {
    chooseWhen:
      "A question about a page of this repository's own web app, or about what its server does for that page. Take the adapter that codebook_status reports ready and read its start page, named in adapters.",
    example: 'viteQuickStart.configuration',
    exampleChanges:
      'This one is for Vite; each other adapter has one on its own page.',
    completes: { profile: REPOSITORY_BROWSER_PROFILE },
    rules: [
      ARTICLE_RULE,
      PANES_RULE,
      DEV_SERVER_LOOK_UP,
      ...BROWSER_PLACE_RULES,
      INSPECTION_RULE,
      SOURCE_RANGE_RULE,
    ],
    tellTheLearnerFirst: BROWSER_DUTIES,
    // Every call but the last entry: it is about recorded stops, which a version 1 configuration as the example refuses, and stands in operationsQuickStart too.
    callsToFirstStop: [
      { from: 'viteQuickStart.callOrder', beginning: 'codebook_status:' },
      { from: 'viteQuickStart.callOrder', beginning: 'codebook_sources, then' },
      { from: 'viteQuickStart.callOrder', beginning: 'codebook_publish_book:' },
      { from: 'viteQuickStart.callOrder', beginning: 'codebook_start:' },
      { from: 'viteQuickStart.callOrder', beginning: 'Poll the run resource' },
      { from: 'viteQuickStart.callOrder', beginning: 'codebook_action' },
      { from: 'viteQuickStart.callOrder', beginning: 'At each pause' },
    ],
  },
}

/** What a browser adapter's quick start needs beside it before a first start. */
export const BROWSER_QUICK_START_RULES = [
  ARTICLE_RULE,
  PANES_RULE,
  ...BROWSER_PLACE_RULES,
  INSPECTION_RULE,
  SOURCE_RANGE_RULE,
] as const

/** Each adapter of the `repository-browser` profile with the section that is its start page, or the address of a help of its own, how the names of its sections begin, the apps it runs and what the learner hears first. */
export const BROWSER_ADAPTER_PAGES = {
  'next-dev-webpack': {
    section: 'nextQuickStart',
    sectionPrefixes: [
      'next',
      'serverRender',
      'routeHandler',
      'apiRoute',
      'operationsSeveralPages',
    ],
    when: 'a Next app, App Router or Pages Router',
    tellTheLearnerFirst: [
      ...BROWSER_DUTIES,
      LIBRARY_BUILD_DUTY,
      'With reverseProxy: ask one question for the origin the learner opens and the port their proxy forwards to, unless they stated both, and never guess the port. Then name both, and that Codebook starts the development server on that port itself.',
      'When getServerSideProps, getStaticProps or a function they visibly call writes or sends something (a database write, an email, a payment): the run executes it at least twice. Ask first; the learner decides.',
    ],
  },
  'vite-dev': {
    section: 'viteQuickStart',
    sectionPrefixes: ['vite'],
    when: 'a Vite app, or vite-plus (vp dev)',
    tellTheLearnerFirst: [
      ...BROWSER_DUTIES,
      LIBRARY_BUILD_DUTY,
      API_SERVER_DUTY,
    ],
  },
  'react-scripts-dev': {
    section: 'reactScriptsQuickStart',
    sectionPrefixes: ['reactScripts'],
    when: 'a Create React App app (react-scripts)',
    tellTheLearnerFirst: [...BROWSER_DUTIES, LIBRARY_BUILD_DUTY],
  },
  'expo-web-dev': {
    section: 'expoWebQuickStart',
    sectionPrefixes: ['expoWeb'],
    when: 'an Expo app on the web (Metro)',
    tellTheLearnerFirst: [...BROWSER_DUTIES, API_SERVER_DUTY],
  },
  'static-page': {
    section: 'staticPageQuickStart',
    sectionPrefixes: ['staticPage'],
    when: 'a plain index.html without a bundler',
    tellTheLearnerFirst: [...BROWSER_DUTIES, LIBRARY_BUILD_DUTY],
  },
  // Its start page is that of its own help, with its own rules and duties.
  [LARAVEL_ADAPTER]: {
    readAt: `codebook://help/${LARAVEL_ADAPTER}`,
    sectionPrefixes: [],
    when: 'a page of a Laravel app (a folder with artisan)',
  },
} as const

/**
 * Gives the address of an adapter's own start page: a section of the browser help, or the help of an adapter that has one.
 * Called for the `adapters` of the browser help's start page and for the `helpUri` of each adapter in `codebook_status`.
 * @param page - The adapter's page.
 * @returns The address a chat reads.
 * @example adapterPageAddressOf(BROWSER_ADAPTER_PAGES['vite-dev']) // => 'codebook://help/repository-browser/viteQuickStart'
 */
export function adapterPageAddressOf(
  page: (typeof BROWSER_ADAPTER_PAGES)[keyof typeof BROWSER_ADAPTER_PAGES],
): string {
  return 'readAt' in page
    ? page.readAt
    : `codebook://help/${REPOSITORY_BROWSER_PROFILE}/${page.section}`
}

/** What each section of a help holds, in a few words, for the list of sections on its start page; a section without an entry is listed by its name alone. */
export const HELP_SECTION_TOPICS: Readonly<Record<string, string>> = {
  adapters: 'which kinds of test run, and the adapter of each',
  additionalStops: 'several stops in one run',
  anchors: "this profile's errors, each with its fix",
  apiServer: 'the server that the app or the extension calls, in the same run',
  apiRouteStops: 'stops in a Next pages/api route',
  attribution: 'whose request reached a stop',
  bun: 'a server that runs on Bun',
  cargo:
    "a Cargo folder below the root, features, and a first build's progress",
  bunTest: "a test on Bun's test runner (adapter bun-test)",
  codes: "this profile's errors, each with its fix",
  command: 'what the build command must be',
  commandExample: 'a complete declaration for a test that a script builds',
  configurationSchema: 'every field with its type and limits',
  confirmation: 'the question the learner answers in the editor',
  contentScript: 'stops in a content script',
  devServer:
    'a Vite or react-scripts app whose script wraps its server or needs a variable',
  disclosures: 'what to tell the learner about the run',
  end: 'how a run ends and what it reports',
  entry: 'what the profile runs',
  environment: 'which variables the program gets',
  events: 'the events a run writes',
  failureExamples: 'failed runs, explained',
  gestures: 'right click, drag, toolbar button',
  indexBases: 'which numbers count from 0 and which from 1',
  initialState: 'the state the page starts in',
  inspections: 'which values a stop can read',
  learnerPauses: "the learner's own breakpoints",
  learning: 'which explanations a saved run still lacks',
  library: 'an Example run on the checked-out library',
  limits: 'times, sizes and what does not run',
  masking: 'which texts read [masked], and which secrets are not recognized',
  movedStops: 'a stop the debugger moved to another line',
  nextPackageRoot: 'a Next app below the repository root',
  nextRefusals: 'errors of a Next start, each with its fix',
  nextReverseProxy: "a Next app behind the learner's own proxy",
  nextSupport: 'where in a Next app a stop can stand',
  notReached: 'a stop that no request reached',
  nodeNative: "a test on Node's own test runner (adapter node-native)",
  jest: 'a test on Jest (adapter jest)',
  mocha: 'a test on Mocha (adapter mocha)',
  otherRunners: 'tests of tape, uvu, tap, Jasmine, AVA or plain assert',
  nodeOptions:
    "Node options of the project's own command (--import, --conditions)",
  operations: 'the kinds of operation, a search field, what may load a page',
  operationsDeclare: 'the fields of an operation',
  operationsErrorCodes: 'errors of operations, each with its fix',
  operationsPress: 'a screen only a keyboard shortcut opens',
  operationsQuickStart: 'several steps, or a password the learner types',
  operationsSecrets: 'secrets the learner types',
  operationsSeveralPages: 'several pages; a reload; no sign-in yet',
  package: 'a test of a package: its folder, its name and its build',
  pageRequests: 'requests a page sent before a pause',
  pageSize: 'a phone or another window size; a control nobody sees',
  phases: 'the phases of a run and the outcomes of a click',
  prerequisites: 'what must be installed',
  profile: 'the profile as codebook_status describes it',
  quickStart: 'every call from the status to the result',
  recordedStops: 'a stop inside work that has a time limit',
  recovery: 'what to do after a failure',
  refusals: 'what refuses a start, and the fix',
  replay: 'what the learner replays',
  request: 'the declared request',
  requests:
    'request headers, variables, further requests and what they carry, a response that stays open',
  resultFields: 'the observed result',
  results: 'passed, failed or stopped by a signal',
  retainedFormats: 'saved studies of older versions',
  routeHandlerQuickStart: 'a Next route handler (app/**/route.ts)',
  routeHandlerStops: 'stops in a Next route handler',
  runResource: 'what the run says of the application it started',
  samples: 'more complete configurations',
  save: 'saving the explanation after the run',
  savedSession: 'an app behind sign-in (saved session)',
  scriptSelection: 'which script can run',
  startHere: 'how to choose the adapter, the app and the right section',
  seedRules:
    "the state the extension's browser starts with, and values the learner types",
  sequence: 'the run in detail',
  servers:
    'the two servers Codebook starts for the page, their addresses and variables',
  serverAnswer: 'how long a first compile may take',
  serverRenderErrors: 'errors of a server render, each with its fix',
  serverRenderMigration: 'server renders with an older configuration',
  serverRenderQuickStart:
    'server code of a Next page (a server component, getServerSideProps)',
  signIn: 'a server path behind sign-in',
  since: 'what changed with the API versions',
  sourceBinding: 'how a stop binds to the running code',
  sources: 'which files can be cited, long ones in ranges',
  states: 'the states of a run',
  stopRules: 'where a stop can stand',
  stopping: 'how a run is stopped, and what it can leave running',
  stops: 'where a stop can stand and what it reads',
  studies: 'how the run is saved and replayed',
  summary: 'what a run does',
  supportedShape: 'what can run',
  tab: 'the page behind a popup',
  test: 'how the test is named and recognized',
  testSelection: 'how the test is named',
  values: 'which variables a stop reads, and how they are named',
  viteApiServer: 'a Vite page that calls a Node API of this repository',
  viteFirstRun: "a Vite app's first run",
  viteLibrary: 'a Vite Example run on the checked-out library',
  vitePackageRoot: 'a Vite app below the repository root',
  viteRefusals: 'errors of a Vite start, each with its fix',
  viteServerStops:
    'server code that a Vite app runs in its dev server (a server function, a load function, an API route)',
  viteSupport: 'which code of a Vite app a stop can stand in',
  vocabulary: 'the words of this help',
  walkthrough: 'every call from the status to the saved replay',
  whichRequest: 'which request of the page pauses PHP',
  workedExample: 'a whole extension with its run',
  projectBuild: 'an extension any bundler builds',
  wxtBuild: 'an extension built with WXT',
}
