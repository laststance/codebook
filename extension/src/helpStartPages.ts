import {
  DEV_SERVER_LOOK_UP,
  REPOSITORY_BROWSER_PROFILE,
  START_OPTIONS_API,
} from './constants'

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
  /** Set when the example is the configuration alone, which the page completes to a whole `codebook_start`. */
  completes?: { profile: string }
  /** What refuses a start or a stop most often. */
  rules: readonly StartPageText[]
  /** The calls from here to the first stop. */
  callsToFirstStop: readonly StartPageText[]
}

/** How every stop is cited, said on each start page: ten recorded sessions held three refused publications, each sent again without its learningItemId. */
const ARTICLE_RULE =
  "Publish the article before the start: codebook_publish_book with one node whose anchors cite the code of every stop (path, hash, startLine, endLine), expectedRevision 0 for a new bookId, and no learningItemId. anchorIndex is the place of a stop's anchor in that node, from 0; the stop's line lies inside that anchor's lines and its hash is the one codebook_source answered."

/** How a chat reads source without a file in between: two whole sources of one recorded run took 105 and 123 KB. */
const SOURCE_RANGE_RULE =
  "Find the code with your own search, then ask codebook_source for that range with startLine and endLine. path, hash and lineCount stay the whole file's. A whole file of more than about 200 lines does not fit one answer."

/** Which values a JavaScript debugger reads without running code. */
const INSPECTION_RULE =
  'Inspect a variable or a plain property that holds its value before the line runs. A getter, a call or a Map size is no such value: declare it with required: false or choose another.'

/** Makes a chat look for the options of Node that the project's own command gives a server or a script; what may be declared stands in the section. @example nodeOptionsLookUp('node-server') // names codebook://help/node-server/nodeOptions */
function nodeOptionsLookUp(profile: 'node-server' | 'node-script'): string {
  return `When the project's own command gives Node options before the file (--import, --conditions, another flag) or starts a .ts file with plain node, read codebook://help/${profile}/nodeOptions: nodeOptions, and loader "node", say the same here (API ${START_OPTIONS_API}).`
}

/** The same for a test of Node's own runner. */
const TEST_NODE_OPTIONS_LOOK_UP = `When the project's own command gives Node options beside --test (--import, --conditions, module mocks), read codebook://help/node-test/nodeNative/nodeOptions: nodeOptions says the same here, with adapter node-native (API ${START_OPTIONS_API}).`

/** How the Study workspace is opened before a run that needs it. */
const OPEN_STUDY_STEP =
  'Open the Study first, from the presentation that codebook_status answers: when its state is closed, codebook_presentation with action select, its mode, its presentationId and its presentationControlRevision as expectedRevision; then, when reader.contentTab is not live or reader.followingCurrentRun is false, codebook_return_current with reader.contentRevision as expectedRevision.'

/** The start page of each profile that has one, and of each browser adapter under the section that is its quick start; {@link readHelpPage} composes them. A profile without an entry answers its help folded to fit ({@link foldToFit}). */
export const HELP_START_PAGES: Readonly<Record<string, HelpStartPage>> = {
  'node-test': {
    chooseWhen:
      'A question about a JavaScript or TypeScript test of this repository, or about library behavior such a test exercises. For library behavior put a stop in the library source the test calls, not only in the test file. Take the adapter from the runner: bun-test when the test file imports bun:test, node-native when it imports node:test, vitest-node for a Vitest test (vp test included); no other runner runs here.',
    example: 'example',
    rules: [
      { from: 'entry' },
      ARTICLE_RULE,
      { from: 'testSelection' },
      TEST_NODE_OPTIONS_LOOK_UP,
      INSPECTION_RULE,
      SOURCE_RANGE_RULE,
    ],
    callsToFirstStop: [
      OPEN_STUDY_STEP,
      { from: 'walkthrough', beginning: 'codebook_sources, then' },
      { from: 'walkthrough', beginning: 'codebook_publish_book:' },
      { from: 'walkthrough', beginning: 'codebook_start with' },
      { from: 'walkthrough', beginning: 'Read the run until participants' },
      { from: 'walkthrough', beginning: 'At each stop read' },
    ],
  },
  'node-server': {
    chooseWhen:
      "One request to this repository's own Node or Bun HTTP server, asked with no screen.",
    example: 'samples.minimalGet',
    rules: [
      { from: 'entry' },
      ARTICLE_RULE,
      { from: 'supportedShape', beginning: 'The entry is a' },
      { from: 'supportedShape', beginning: 'No watch mode' },
      nodeOptionsLookUp('node-server'),
      INSPECTION_RULE,
      SOURCE_RANGE_RULE,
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
      'What a script of this repository does when Node or Bun runs it once: a package.json script, or a file the learner names.',
    example: 'samples.esModuleEntry',
    rules: [
      { from: 'scriptSelection' },
      nodeOptionsLookUp('node-script'),
      { from: 'entry' },
      ARTICLE_RULE,
      INSPECTION_RULE,
      SOURCE_RANGE_RULE,
    ],
    callsToFirstStop: [
      { from: 'walkthrough', beginning: 'codebook_sources, then' },
      { from: 'walkthrough', beginning: 'codebook_publish_book:' },
      { from: 'walkthrough', beginning: 'Tell the learner which script' },
      { from: 'walkthrough', beginning: 'codebook_start with' },
      { from: 'walkthrough', beginning: 'Read the run with' },
      { from: 'walkthrough', beginning: 'At each pause read' },
    ],
  },
  'rust-test': {
    chooseWhen:
      'A question about a Rust test of a Cargo workspace, or about what Rust code does when a test calls it. For library code put a stop in the function the test calls.',
    example: 'configurationExample',
    completes: { profile: 'rust-test' },
    rules: [
      ARTICLE_RULE,
      { from: 'stops', beginning: 'A stop belongs to its line' },
      { from: 'stops', beginning: 'A line the compiled test holds no code' },
      { from: 'stops', beginning: 'Require a value that exists' },
      { from: 'stops', beginning: 'A value is masked by its name' },
      SOURCE_RANGE_RULE,
    ],
    callsToFirstStop: [
      'Tell the learner which test Cargo will compile and run, that a first build can take minutes, and that the test does what its code does.',
      { from: 'walkthrough', beginning: '2. Call' },
      { from: 'walkthrough', beginning: '3. Read the run' },
      { from: 'walkthrough', beginning: '4. At a pause' },
    ],
  },
  'rust-bin': {
    chooseWhen:
      'What a binary of a Cargo workspace (cargo run) does with its arguments.',
    example: 'configurationExample',
    completes: { profile: 'rust-bin' },
    rules: [
      ARTICLE_RULE,
      { from: 'stops', beginning: 'Put stops on executable' },
      { from: 'stops', beginning: 'Each declared line' },
      { from: 'stops', beginning: 'Unbound stops refuse' },
      { from: 'confirmation' },
      SOURCE_RANGE_RULE,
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
      'A question about a Swift test, or about what Swift code does when a test calls it, in a repository whose own script builds its tests with swiftc.',
    example: 'configurationExample',
    completes: { profile: 'swift-test' },
    rules: [
      { from: 'command' },
      { from: 'test', beginning: '`testLine`' },
      { from: 'test', beginning: '`testName`' },
      ARTICLE_RULE,
      { from: 'stops' },
      { from: 'confirmation' },
      SOURCE_RANGE_RULE,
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
      "A question about this repository's own Manifest V3 Chrome extension: its popup, one of its pages, its service worker or a content script.",
    example: 'quickStart.example',
    rules: [
      { from: 'stopRules', beginning: 'A page stop must' },
      { from: 'stopRules', beginning: 'A service-worker stop must' },
      { from: 'stopRules', beginning: 'No worker startup code' },
      { from: 'stopRules', beginning: 'No page startup code' },
      { from: 'stopRules', beginning: 'For adapter chrome-mv3-unpacked' },
      { from: 'stopRules', beginning: 'No content scripts with world' },
      { from: 'disclosures.testProfile' },
      { from: 'disclosures.acknowledgedPermissions' },
      ARTICLE_RULE,
      SOURCE_RANGE_RULE,
    ],
    callsToFirstStop: [
      { from: 'quickStart.callOrder', beginning: 'codebook_sources, then' },
      { from: 'quickStart.callOrder', beginning: 'codebook_start with' },
      { from: 'quickStart.callOrder', beginning: 'codebook_action with' },
      { from: 'quickStart.callOrder', beginning: 'Read the run resource' },
    ],
  },
  [REPOSITORY_BROWSER_PROFILE]: {
    chooseWhen:
      "A question about a page of this repository's own web app, or about what its server does for that page. Take the adapter that codebook_status reports ready and read its own start page, which adapters names here.",
    example: 'viteQuickStart.configuration',
    completes: { profile: REPOSITORY_BROWSER_PROFILE },
    rules: [
      ARTICLE_RULE,
      DEV_SERVER_LOOK_UP,
      INSPECTION_RULE,
      SOURCE_RANGE_RULE,
    ],
    callsToFirstStop: [OPEN_STUDY_STEP, { from: 'viteQuickStart.callOrder' }],
  },
}

/** What a browser adapter's quick start needs beside it before a first start. */
export const BROWSER_QUICK_START_RULES = [
  OPEN_STUDY_STEP,
  ARTICLE_RULE,
  INSPECTION_RULE,
  SOURCE_RANGE_RULE,
] as const

/** Each adapter of the `repository-browser` profile with the section that is its start page and the apps it runs. */
export const BROWSER_ADAPTER_PAGES = {
  'next-dev-webpack': {
    section: 'nextQuickStart',
    when: 'a Next app, App Router or Pages Router',
  },
  'vite-dev': {
    section: 'viteQuickStart',
    when: 'a Vite app, or vite-plus (vp dev)',
  },
  'react-scripts-dev': {
    section: 'reactScriptsQuickStart',
    when: 'a Create React App app (react-scripts)',
  },
  'expo-web-dev': {
    section: 'expoWebQuickStart',
    when: 'an Expo app on the web (Metro)',
  },
  'static-page': {
    section: 'staticPageQuickStart',
    when: 'a plain index.html without a bundler',
  },
} as const

/** What each section of a help holds, in a few words, for the list of sections on its start page; a section without an entry is listed by its name alone. */
export const HELP_SECTION_TOPICS: Readonly<Record<string, string>> = {
  additionalStops: 'several stops in one run',
  anchors: "this profile's errors, each with its fix",
  apiRouteStops: 'stops in a Next pages/api route',
  attribution: 'whose request reached a stop',
  bun: 'a server that runs on Bun',
  bunTest: "a test on Bun's test runner (adapter bun-test)",
  codes: "this profile's errors, each with its fix",
  command: 'what the build command must be',
  configurationSchema: 'every field with its type and limits',
  confirmation: 'the question the learner answers in the editor',
  contentScript: 'stops in a content script',
  devServer:
    'a Vite or react-scripts app whose script wraps its server or needs a variable',
  disclosures: 'what to tell the learner about the run',
  end: 'how a run ends and what it reports',
  entry: 'what the profile runs',
  events: 'the events a run writes',
  failureExamples: 'failed runs, explained',
  indexBases: 'which numbers count from 0 and which from 1',
  initialState: 'the state the page starts in',
  inspections: 'which values a stop can read',
  learnerPauses: "the learner's own breakpoints",
  learning: 'which explanations a saved run still lacks',
  library: 'an Example run on the checked-out library',
  limits: 'times, sizes and what does not run',
  nextPackageRoot: 'a Next app below the repository root',
  nextRefusals: 'errors of a Next start, each with its fix',
  nextReverseProxy: "a Next app behind the learner's own proxy",
  nextSupport: 'which code of a Next app a stop can stand in',
  nodeNative: "a test on Node's own test runner (adapter node-native)",
  nodeOptions:
    "Node options of the project's own command (--import, --conditions)",
  operationsDeclare: 'the fields of an operation',
  operationsErrorCodes: 'errors of operations, each with its fix',
  operationsPress: 'a screen that only a keyboard shortcut opens',
  operationsQuickStart:
    'several steps, or a password the learner types in the editor',
  operationsSecrets: 'secrets the learner types',
  pageRequests: 'the requests a page sent before a pause',
  phases: 'the phases of a run and the outcomes of a click',
  prerequisites: 'what must be installed',
  profile: 'the profile as codebook_status describes it',
  quickStart: 'every call from the status to the result',
  recovery: 'what to do after a failure',
  refusals: 'what refuses a start, and the fix',
  replay: 'what the learner replays',
  request: 'the one request of a run',
  resultFields: 'the observed result',
  results: 'passed, failed or stopped by a signal',
  retainedFormats: 'saved studies of older versions',
  routeHandlerQuickStart: 'a Next route handler (app/**/route.ts)',
  routeHandlerStops: 'stops in a Next route handler',
  samples: 'more complete configurations',
  save: 'saving the explanation after the run',
  savedSession: 'an app behind sign-in, with a saved session',
  scriptSelection: 'which script can run',
  startHere: 'how to choose the adapter, the app and the right section',
  seedRules: "test data in the extension's browser",
  sequence: 'the run in detail',
  serverRenderErrors: 'errors of a server render, each with its fix',
  serverRenderMigration: 'server renders with an older configuration',
  serverRenderQuickStart:
    'code a Next server runs while it renders a page (a server component, getServerSideProps)',
  signIn: 'a server path behind sign-in',
  since: 'what changed with the API versions',
  sourceBinding: 'how a stop binds to the running code',
  states: 'the states of a run',
  stopRules: 'where a stop can stand',
  stops: 'where a stop can stand and what it reads',
  summary: 'what a run does',
  supportedShape: 'what can run',
  test: 'how the test is named and recognized',
  testSelection: 'how the test is named',
  viteApiServer: 'a Vite page that calls a Node API of this repository',
  viteFirstRun: "a Vite app's first run",
  viteLibrary: 'a Vite Example run on the checked-out library',
  vitePackageRoot: 'a Vite app below the repository root',
  viteRefusals: 'errors of a Vite start, each with its fix',
  viteSupport: 'which code of a Vite app a stop can stand in',
  vocabulary: 'the words of this help',
  walkthrough: 'every call from the status to the saved replay',
  workedExample: 'a whole extension with its run',
  wxtBuild: 'an extension built with WXT',
}
