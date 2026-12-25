// Preloaded by Bun for an `adapter: "bun-test"` node-test run (`bun test --no-install --preload <this file> … ./<test file>`, launched by `launchNodeTest`).
// It must stay free of extension imports: Bun loads it into the learner's test process before the test file. It imports only Node's built-in modules, the inspector preload it shares with the server's bootstrap and the marks of the timers' work, which import only Node's built-in modules, and the hold's names, which import nothing. It reads `bun:test` with `process.getBuiltinModule`; its one `import()` of `bun:test` only compares the functions the test file imports.
import { readFileSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { extname, join, sep } from 'node:path'

import {
  claimLaunchedProcess,
  openInspectorAndWait,
} from './runtimeSupport/bunInspectorPreload'
import {
  BUN_TEST_CALLBACK_APART_MARKER,
  BUN_TEST_HOLD_TOKEN_VARIABLE,
  bunTestHoldGlobalName,
  type BunTestHold,
  type BunTestWindow,
  type BunTestWindowAbsence,
  type KeptBunTestWindow,
} from './runtimeSupport/bunTestHold'
import { switchOffOwnTimeouts } from './runtimeSupport/bunTestOwnTimeouts'
import {
  markOtherTimersWork,
  replaceFunction,
  restoreFunctions,
  type OtherTimersMarks,
  type ReplacedFunction,
} from './runtimeSupport/bunTestTimers'
import { REPOSITORY_RUN_TIMEOUT_MS } from './runtimeSupport/constants'

/** The environment variable that names the one process this bootstrap opened an inspector in; a child the test starts through `node:child_process` (a `fork()` too) inherits it and so recognises it is not that process. `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, get the environment Bun started with instead, which lacks it (Bun 1.4.5); none of them runs this bootstrap anyway, since `bun test` hands its `--preload` to no child and no Worker. It differs from the server bootstrap's, so neither bootstrap mistakes the other's process for its own. */
const INSPECTOR_OWNER_ENV = 'CODEBOOK_BUN_TEST_INSPECTOR_PID'

/** The file name this bootstrap is bundled as; its own `--preload`-style entries are found by it. */
const BOOTSTRAP_FILE_NAME = 'bunTestBootstrap.js'

/** Writes the count of the tests Bun entered; taken from `node:fs` while the bootstrap loads, before the test file runs, so a test file that replaces that module's functions (`mock.module`) does not replace this one. */
const writeTestsEnteredFile = writeFileSync

/** Reads the text of a module that ran before the bootstrap ({@link readModuleSource}) and of the working folder's `bunfig.toml` ({@link workingFolderNamesLoader}); taken while the bootstrap loads, as the writer above is. */
const readModuleFile = readFileSync

/**
 * What a module's source names when it can take Bun's own test functions:
 * - `bunTest`: `bun:test` (an import declaration, `require`, `import()` or `process.getBuiltinModule`);
 * - `jest`: the word `jest`, which names Bun's `jest` under any name the module gives it (`Bun.jest`, `const { jest: getTestApi } = Bun`, `import { jest as getTestApi } from 'bun'`, `require('bun').jest`, a namespace import of `bun`): called, it hands out the functions that `bun:test` holds (Bun 1.4.5, probed);
 * - `bunObject`: what Bun's `jest` belongs to, the global `Bun` or the `bun` module, named by its specifier in quotes.
 */
const BUN_TEST_FUNCTION_SOURCES = {
  bunTest: /bun:test/,
  jest: /\bjest\b/,
  bunObject: /\bBun\b|['"`]bun['"`]/,
} as const

/** The extensions of the files that Bun runs no JavaScript of, through `require` and `import` alike, while no loader setting picks another loader for them: JSON (`package.json` too), JSONC, JSON5, TOML, YAML, text, Markdown, HTML, CSS, WebAssembly and SQLite files, which it loads as data, and native addons, whose machine code no read of their bytes could judge; such a file that holds JavaScript ran none of it (Bun 1.4.5, probed). A file with another extension, or none, runs as code through `require` (probed), so it is read. */
const DATA_MODULE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.json',
  '.jsonc',
  '.json5',
  '.toml',
  '.yaml',
  '.yml',
  '.txt',
  '.md',
  '.html',
  '.css',
  '.wasm',
  '.sqlite',
  '.node',
])

/** The most comments the loader check ({@link CODE_LOADER_NAMING}) reads on one side of the colon: a fifth ends the match, where a key and its loader stand a comment or two apart at most in practice, and the bound keeps the check linear ({@link LOADER_NAMING_GAP}). */
const LOADER_GAP_COMMENTS_LIMIT = 4

/** The most characters of one comment that the loader check ({@link CODE_LOADER_NAMING}) reads: a longer comment ends the match, and the bound keeps the check linear ({@link LOADER_NAMING_GAP}). */
const LOADER_GAP_COMMENT_LIMIT_CHARS = 256

/**
 * What the loader check ({@link CODE_LOADER_NAMING}) reads on each side of the colon, as a pattern's source: whitespace and line breaks around up to {@link LOADER_GAP_COMMENTS_LIMIT} comments of up to {@link LOADER_GAP_COMMENT_LIMIT_CHARS} characters each, block comments (`/* … *\/`) and line comments with the line break that ends them (`// …`).
 * Each piece matches in one way only (a block comment ends at its first `*\/`, a line comment takes its whole line), and the two limits bound what one attempt reads, so the check stays linear. Why bounded: Bun's regular-expression engine gives up a match that takes too many steps and answers no match, so a gap of any length let a long run of comments whose lines end in `type` hide a later loader naming (20,000 such lines hid it after 3.6 s); the whitespace after the last comment stays outside the counted group, where megabytes of spaces made the engine give up too (Bun 1.4.5, probed; final-range CodeRabbit CLI pass).
 */
const LOADER_NAMING_GAP = String.raw`(?:\s*(?:/\*(?=[\s\S]{0,${LOADER_GAP_COMMENT_LIMIT_CHARS}}?\*/)[^*]*\*+(?:[^/*][^*]*\*+)*/|//[^\n\r\u2028\u2029]{0,${LOADER_GAP_COMMENT_LIMIT_CHARS}}[\n\r\u2028\u2029])){0,${LOADER_GAP_COMMENTS_LIMIT}}\s*`

/** Names one of Bun's code loaders where an import attribute or a plugin picks how Bun loads a file (`with { type: 'ts' }`, a plugin's `loader: 'js'`), which runs a file of {@link DATA_MODULE_EXTENSIONS} as code (Bun 1.4.5, probed for `js`, `jsx`, `ts`, `tsx`, `mjs`, `cjs`, `mts` and `cts`). Comments may stand on either side of the colon ({@link LOADER_NAMING_GAP}): Bun reads `with { type: /* note *\/ 'ts' }`, `with { type /* note *\/ : 'ts' }` and a line comment on either side as that loader too (Bun 1.4.5, probed; final-range CodeRabbit CLI pass), which a check that allowed only whitespace there missed. The quotes are single, double or backtick (`\x60`). */
const CODE_LOADER_NAMING = new RegExp(
  String.raw`\b(?:type|loader)['"\x60]?${LOADER_NAMING_GAP}:${LOADER_NAMING_GAP}['"\x60](?:[cm]?[jt]s|[jt]sx)['"\x60]`,
)

/** The configuration file `bun test` reads its loader setting from: the working folder's, where Codebook runs it; a parent folder's and a global `.bunfig.toml` leave its loaders as they are (Bun 1.4.5, probed). */
const BUNFIG_FILE_NAME = 'bunfig.toml'

/** Names Bun's loader setting in a `bunfig.toml` (its `[loader]` table, or a dotted or inline `loader` key), with which Bun runs a file of {@link DATA_MODULE_EXTENSIONS} as code (`".txt" = "js"`, Bun 1.4.5, probed). */
const BUNFIG_LOADER_NAMING = /\bloader\b/

/** Calls a function of the test process; taken while the bootstrap loads, so a test that spies on `Reflect` does not reach it. */
const callFunction = Reflect.apply

/** The module the test file imports Bun's test functions from; named apart from the `import()` that compares them ({@link importsReplacedFunctions}), so the bundle keeps that import as it is and adds no module to the bootstrap. */
const BUN_TEST_MODULE = 'bun:test'

/** The cited test's window the bootstrap keeps, and the check, once the test file loaded, that keeps it only while the test file imports the functions of `bun:test` that the bootstrap replaced ({@link keepTestWindow}). */
type TestWindowKeeper = {
  testWindow: KeptBunTestWindow
  /** Answers whether the test file imports the bootstrap's replacements; when it does not, the marks have stopped and the functions are back, so the window must be dropped. */
  confirmImports: () => Promise<boolean>
}

/**
 * Reads the run's hold token from the launch's environment and removes it from `process.env`, so the test's code does not find it there, nor does a child it starts through `node:child_process`.
 * `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, still get it: Bun hands them the environment it started with, which no change to `process.env` reaches (Bun 1.4.5). The hold stays safe all the same: it lives in this process's global object, which no child process or Worker reaches.
 * Called once, at preload, by the launched process only.
 * @returns The token, or `undefined` when the launch named none (then nothing is held).
 * @example takeHoldToken() // => '0f3c9a1e2b4d4c6e8a0b1c2d3e4f5a6b', and process.env no longer holds it
 */
function takeHoldToken(): string | undefined {
  const token = process.env[BUN_TEST_HOLD_TOKEN_VARIABLE]
  Reflect.deleteProperty(process.env, BUN_TEST_HOLD_TOKEN_VARIABLE)
  return token || undefined
}

/**
 * Registers one hook of `bun:test` from the preload, for every test Bun runs.
 * Called once each, at preload, by {@link holdTestsUntilReleased} (`beforeAll`) and by {@link keepTestWindow} (`beforeEach`, `afterEach` and `afterAll`).
 * @param bunTest - The `bun:test` module, `undefined` outside Bun.
 * @param name - The hook's name.
 * @param hook - What Bun runs there.
 * @returns Whether Bun accepted the hook: `false` in Node, which has no `bun:test`, and outside `bun test`, where Bun refuses its hooks ("Cannot use beforeAll() outside of the test runner.", Bun 1.4.5); a throw there would end the program before it starts.
 * @example registerTestHook(process.getBuiltinModule('bun:test'), 'afterEach', leaveTest) // => true under `bun test`
 */
function registerTestHook(
  bunTest: object | undefined,
  name: string,
  hook: () => unknown,
): boolean {
  const register: unknown = bunTest && Reflect.get(bunTest, name)
  if (typeof register !== 'function') return false
  try {
    Reflect.apply(register, bunTest, [hook])
    return true
  } catch {
    return false
  }
}

/**
 * Replaces three functions of `bun:test` for the window: `onTestFinished` registers a callback that the test registers where the marks ran work as Bun reads it without Codebook ({@link OtherTimersMarks.registerOutsideMarks}), and `beforeAll` and `afterAll` register, right before each hook of the test file, the guard that closes a window that a failed `afterEach` hook left open.
 *
 * Why `onTestFinished`: Bun 1.4.5 misreads how many parameters a callback takes that is registered in an async context, and then waits for a `done` call that a callback without one never makes, so a test whose `onTestFinished` runs in another timer's work (a listener of the test that a timer of the file calls, for example) would never end. Such a callback is registered in no context, and runs in the context the test registered it in, so it reads the learner's own `AsyncLocalStorage` values as without Codebook (/gstack-ship pass 2, Codex outside voice and structured review).
 * Why `beforeAll` and `afterAll`: when an `afterEach` hook of the test file fails, Bun 1.4.5 skips the preload's `afterEach` and the test's `onTestFinished` callbacks, so nothing of the bootstrap's runs before the file's next `beforeAll` or `afterAll` hook, which Bun runs in a scope in the order they were registered: the guard registered right before a hook runs right before it (/gstack-ship pass 1, Codex structured review). The guard is registered in no async context, since it takes no `done` parameter, which Bun would wait for where the test file registers its hook inside an `AsyncLocalStorage` context of its own; the test file's hook stays registered in that context, as without Codebook (/gstack-ship pass 2, Codex outside voice and structured review).
 * A `bun:test` without `onTestFinished` has none that the test could call in another timer's work, and keeps its other functions replaced.
 * Each replacement assigns the result of the call it makes and returns it afterwards, so no call is in tail position: Bun's engine drops a tail call's frame, and its debugger then shows Codebook's frame below the test's later, unrelated calls, as it did after every `onTestFinished` call (Bun 1.4.5, /gstack-ship pass 1, red team).
 * Called once, at preload, by {@link keepTestWindow}, after the window's own hooks were registered.
 * @param bunTest - The `bun:test` module.
 * @param marks - The marks of the timers' work.
 * @param closeLeftOpenWindow - The guard.
 * @returns The functions replaced; `undefined` when one of them could not be replaced (a `bunfig.toml` preload made it a property that refuses to be set, or one that throws), with those replaced before it put back.
 * @example replaceBunTestFunctions(process.getBuiltinModule('bun:test'), marks, closeLeftOpenWindow) // => three replaced functions under bun test
 */
function replaceBunTestFunctions(
  bunTest: object,
  { registerOutsideMarks, runInNoContext }: OtherTimersMarks,
  closeLeftOpenWindow: () => void,
): ReplacedFunction[] | undefined {
  const replaced: ReplacedFunction[] = []
  /** Registers a hook of the test file behind the guard; a registration without a function is refused by Bun in its own words, without the guard. */
  const registerGuarded = (
    register: Parameters<typeof callFunction>[0],
    thisArgument: unknown,
    registration: unknown[],
  ): unknown => {
    let result: unknown
    if (typeof registration[0] === 'function') {
      runInNoContext(() => {
        callFunction(register, thisArgument, [closeLeftOpenWindow])
      })
      result = callFunction(register, thisArgument, registration)
    } else result = callFunction(register, thisArgument, registration)
    return result
  }
  const calls = {
    onTestFinished: (
      register: Parameters<typeof callFunction>[0],
      thisArgument: unknown,
      registration: unknown[],
    ): unknown => {
      let result: unknown
      registerOutsideMarks(registration, (registered) => {
        result = callFunction(register, thisArgument, registered)
      })
      return result
    },
    beforeAll: registerGuarded,
    afterAll: registerGuarded,
  }
  try {
    const areReplaced = Object.entries(calls).every(([name, call]) => {
      const installed = replaceFunction(bunTest, name, call, new Map())
      if (installed !== undefined) replaced.push(installed)
      // Only onTestFinished may be missing: the hold and the window registered the other two.
      return (
        installed !== undefined ||
        (name === 'onTestFinished' &&
          typeof Reflect.get(bunTest, name) !== 'function')
      )
    })
    if (areReplaced) return replaced
  } catch {
    // A module property that throws when it is set refuses the replacement as one that keeps its function does.
  }
  restoreFunctions(replaced)
  return undefined
}

/**
 * Tells whether the test file imports the functions of `bun:test` that the bootstrap replaced: the module that a dynamic `import()` returns once the test file loaded is the one its import declarations bound.
 * Why it exists: Bun 1.4.5 makes that module from `bun:test`'s functions the first time a file imports it, so a `bunfig.toml` test preload that imports `bun:test` before the bootstrap loads hands every later import Bun's own functions, not the replacements (/gstack-ship pass 1, Codex outside voice), and so does one that uses Bun's test functions as globals without naming `bun:test`, since Bun imports it for that preload (probed, /gstack-ship pass 2); `require('bun:test')` reads the module object, which holds the replacements once the bootstrap loaded, and a function a module took with it before is found apart ({@link couldEarlierModulesHoldBunTestFunctions}).
 * Called by the check of {@link keepTestWindow}, from the hold's `beforeAll`, once the test file loaded and before any test runs.
 * @param replaced - The functions the bootstrap replaced.
 * @returns `true` when the module holds every replacement; `false` when one is Bun's own, or the import failed.
 * @example await importsReplacedFunctions(replaced) // => false once a bunfig.toml preload ran `import { expect } from 'bun:test'`
 */
async function importsReplacedFunctions(
  replaced: readonly Pick<ReplacedFunction, 'name' | 'replacement'>[],
): Promise<boolean> {
  try {
    const imported: unknown = await import(BUN_TEST_MODULE)
    return (
      typeof imported === 'object' &&
      imported !== null &&
      replaced.every(
        ({ name, replacement }) => Reflect.get(imported, name) === replacement,
      )
    )
  } catch {
    return false
  }
}

/** What the modules that ran before the bootstrap name between them, of what reaches Bun's own test functions through Bun's `jest` ({@link BUN_TEST_FUNCTION_SOURCES}), and whether one of them names a code loader ({@link CODE_LOADER_NAMING}). */
type EarlierModulesNames = {
  jest: boolean
  bunObject: boolean
  codeLoader: boolean
}

/**
 * Tells whether Bun runs no JavaScript of a module's file by its extension ({@link DATA_MODULE_EXTENSIONS}): it loads it as data, or as a native addon, while no loader setting picks another loader for it.
 * Called by {@link couldEarlierModulesHoldBunTestFunctions} for each module that ran before the bootstrap.
 * @param file - The module's file, as Bun's module registry names it.
 * @returns `true` for a JSON, JSONC, JSON5, TOML, YAML, text, Markdown, HTML, CSS, WebAssembly, SQLite or native addon file; `false` for any other, one without an extension included.
 * @example isDataModule('/repo/package.json') // => true; isDataModule('/repo/test/setup.ts') // => false
 */
function isDataModule(file: string): boolean {
  return DATA_MODULE_EXTENSIONS.has(extname(file))
}

/**
 * Reads the text of one module that ran before the bootstrap.
 * Called by {@link readEarlierModules} for each module it reads.
 * @param file - The module's file, as Bun's module registry names it.
 * @returns Its text; `undefined` when it cannot be read (a module made by a plugin, a file removed since).
 * @example readModuleSource('/repo/test/setup.ts') // => "import { GlobalRegistrator } from '@happy-dom/global-registrator'\n…"
 */
function readModuleSource(file: string): string | undefined {
  try {
    return readModuleFile(file, 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Reads what some of the modules that ran before the bootstrap name, of what could take Bun's own test functions ({@link BUN_TEST_FUNCTION_SOURCES}).
 * Called by {@link couldEarlierModulesHoldBunTestFunctions}: once for the modules Bun runs as code, and once for those it loads as data, which it reads only when a loader setting can run them as code.
 * @param files - The modules' files, as Bun's module registry names them.
 * @returns
 * - `'a module loaded before the bootstrap names bun:test'` when one of them names `bun:test`;
 * - `'a module loaded before the bootstrap cannot be read'` when one of them cannot be read, since it may name it;
 * - else what they name between them ({@link EarlierModulesNames}).
 * @example readEarlierModules(['/repo/test/happydom.ts']) // => { jest: false, bunObject: false, codeLoader: false } for a preload that only registers happy-dom's globals
 */
function readEarlierModules(
  files: readonly string[],
): BunTestWindowAbsence | EarlierModulesNames {
  const named: EarlierModulesNames = {
    jest: false,
    bunObject: false,
    codeLoader: false,
  }
  for (const file of files) {
    const source = readModuleSource(file)
    // A source that cannot be read may name bun:test, or Bun's jest.
    if (source === undefined)
      return 'a module loaded before the bootstrap cannot be read'
    if (BUN_TEST_FUNCTION_SOURCES.bunTest.test(source))
      return 'a module loaded before the bootstrap names bun:test'
    named.jest ||= BUN_TEST_FUNCTION_SOURCES.jest.test(source)
    named.bunObject ||= BUN_TEST_FUNCTION_SOURCES.bunObject.test(source)
    named.codeLoader ||= CODE_LOADER_NAMING.test(source)
  }
  return named
}

/**
 * Tells whether the modules read name Bun's `jest` between them: one names the word `jest`, and one, the same or another, names `Bun` or the `bun` module, since a module can hand `Bun` on under another name (`export const runtime = Bun`) to one that calls its `jest`.
 * Called by {@link couldEarlierModulesHoldBunTestFunctions} once it read the modules that ran before the bootstrap.
 * @param names - What each read of those modules found ({@link readEarlierModules}).
 * @returns `"a module loaded before the bootstrap names Bun's jest"` when they name both; `undefined` otherwise.
 * @example namesBunJestBetween([{ jest: true, bunObject: false, codeLoader: false }, { jest: false, bunObject: true, codeLoader: false }]) // => "a module loaded before the bootstrap names Bun's jest"
 */
function namesBunJestBetween(
  names: readonly EarlierModulesNames[],
): BunTestWindowAbsence | undefined {
  const namesJest = names.some(({ jest }) => jest)
  const namesBunObject = names.some(({ bunObject }) => bunObject)
  return namesJest && namesBunObject
    ? "a module loaded before the bootstrap names Bun's jest"
    : undefined
}

/**
 * Tells whether the working folder's `bunfig.toml` names Bun's loader setting ({@link BUNFIG_LOADER_NAMING}), with which Bun runs a file it loads as data otherwise as code.
 * Called by {@link couldEarlierModulesHoldBunTestFunctions}, once, when no module that ran before the bootstrap names a code loader.
 * @returns `true` when it names one, or is there and cannot be read; `false` when it names none, or the folder holds none.
 * @example workingFolderNamesLoader() // => false beside a bunfig.toml that holds only `[test]\npreload = ["./happydom.ts"]`
 */
function workingFolderNamesLoader(): boolean {
  try {
    return BUNFIG_LOADER_NAMING.test(
      readModuleFile(join(process.cwd(), BUNFIG_FILE_NAME), 'utf8'),
    )
  } catch (error) {
    // A bunfig.toml that is there but cannot be read may name one.
    return !(error instanceof Error && Reflect.get(error, 'code') === 'ENOENT')
  }
}

/**
 * Tells why code that ran before the bootstrap could have taken `onTestFinished`, `beforeAll` or `afterAll` of `bun:test` before the bootstrap replaced them, from the modules in Bun's module registry outside the bootstrap's own folder and Bun's own modules: one names `bun:test`; one names `jest` while one names `Bun` or the `bun` module; or one, or the registry's list of them, cannot be read.
 *
 * Why it exists: a working folder's `bunfig.toml` test preload, and every module it loads, runs before the bootstrap (Bun 1.4.5), and a function it takes then (`const { onTestFinished } = require('bun:test')`, kept for a helper) stays Bun's own, which no replacement reaches: called in another timer's work, Bun waits there for a done call that never comes, and a hook registered through it has no guard (/gstack-ship pass 2, Codex outside voice and structured review). Bun's `jest` hands out the same functions under any name a module gives it (`const { jest: getTestApi } = Bun`, `import { jest } from 'bun'`), so the word `jest` counts beside `Bun` or the `bun` module, also when another module of the registry names the object, as one that hands `Bun` on under another name (Bun 1.4.5, probed; /gstack-ship pass 3, Codex structured review and outside voice). Bun's registry lists every such module, the ones a preload imports or requires included (Bun 1.4.5). It lists Bun's own modules too, by a bare name that `node:module`'s `isBuiltin` knows, such as the `ws` that Bun gives happy-dom in place of the package (Bun 1.4.5, probed): they hold Bun's code, not the learner's, and no file to read, so they are left out, where a module that cannot be read would leave no window beside every happy-dom preload (/gstack-ship pass 3, probed with happy-dom 21.0.4). A preload whose modules name none of these, as one that only registers happy-dom's globals, could not have taken them, so the window stays beside it. A preload that uses Bun's test functions as globals without naming `bun:test` makes Bun's import of `bun:test` for it, which the check of the test file's imports finds instead ({@link importsReplacedFunctions}).
 * A file that Bun loads as data ({@link isDataModule}: a `package.json` with a script named `bun:test`, a large JSON fixture) runs no code, so it is neither read nor matched (/gstack-ship pass 3, Codex outside voice and structured review), unless a loader setting can run it as code: a module that names a code loader ({@link CODE_LOADER_NAMING}), or the working folder's `bunfig.toml` that names one ({@link workingFolderNamesLoader}); then it is read as the others are.
 * Not seen: code that names `bun:test`, `Bun`, the `bun` module, `jest` or a loader under a computed name (`require(['bun', 'test'].join(':'))`, `Bun['je' + 'st']`), code that a module runs from a string or a file it reads (`eval`, `node:vm`), a native addon's machine code, and a plugin's module that takes the name of one of Bun's own (`build.module('ws', …)`).
 * Called once, at preload, by {@link holdTestsUntilReleased}, before the bootstrap marks or replaces anything: Bun loads the test file after the preloads, so every module in the registry then that is not the bootstrap's own ran before it.
 * @returns Why such a module could have taken them ({@link BunTestWindowAbsence}): it names `bun:test`, it names Bun's `jest`, or it cannot be read, also when the registry cannot be listed (/gstack-ship pass 3, native adversarial review); `undefined` when none could.
 * @example couldEarlierModulesHoldBunTestFunctions() // => "a module loaded before the bootstrap names Bun's jest" beside a bunfig.toml test preload that runs `const { jest: getTestApi } = Bun`; undefined beside one that only registers happy-dom's globals
 */
function couldEarlierModulesHoldBunTestFunctions():
  BunTestWindowAbsence | undefined {
  try {
    const ownFolder = `${__dirname}${sep}`
    // Bun's own modules, such as the ws it gives happy-dom in place of the package, are listed by their bare name and hold no file.
    const files = Object.keys(require.cache).filter(
      (file) => !file.startsWith(ownFolder) && !isBuiltin(file),
    )
    const codeNames = readEarlierModules(
      files.filter((file) => !isDataModule(file)),
    )
    if (typeof codeNames === 'string') return codeNames
    // A file that Bun loads as data runs as code where a loader setting says so, so it is read then too.
    const canRunDataAsCode = codeNames.codeLoader || workingFolderNamesLoader()
    const dataNames = readEarlierModules(
      canRunDataAsCode ? files.filter(isDataModule) : [],
    )
    if (typeof dataNames === 'string') return dataNames
    return namesBunJestBetween([codeNames, dataNames])
  } catch {
    // A registry that cannot be listed (a preload made Object.keys throw on it) may hold such a module.
    return 'a module loaded before the bootstrap cannot be read'
  }
}

/**
 * Keeps the cited test's window in a preload `beforeEach` and `afterEach`: open from the first, which also counts the test Bun entered, to the second, so the run can tell at a pause whether the cited test was running; a preload `afterAll` writes the count into the file the run's release named once the tests ended.
 *
 * Why it exists: a `beforeAll` or `afterAll` hook of the test file, or of a describe, can run a declared stop's line while Bun's report still shows that the cited test passed, and such a pause must not count as the test's observation. Bun runs the preload's `beforeEach` before the test file's own and its `afterEach` after the file's own (Bun 1.4.5), so the file's `beforeEach` and `afterEach` run inside the window and its `beforeAll` and `afterAll` outside it. A working folder's `bunfig.toml` test preload loads before this one, so its global `beforeEach` runs before the window opens and its `afterEach` inside it (Bun 1.4.5, Cycle 0156 /gstack-ship pass 3, red team): a pause in that `beforeEach` is outside the cited test too.
 * Work that another timer started can run while the window is open, such as a timer that the test file set while it loaded: the window's `read` answers it as outside the test ({@link markOtherTimersWork}, Cycle 0157, crf#08). A test that itself began in such work (that timer calls the `done` of the test's earlier attempt with an error, or throws in it, and Bun 1.4.5 enters the next attempt within that call) reads as that work does, so `read` then answers nothing and the run attributes no stop to the test; so does work that the marks cannot tell from another timer's, such as the test's continuation that runs inside such a timer's callback once that callback ran the event loop (/gstack-ship pass 1), and a test that Bun began inside the callback of a timer that fired before it, once that callback ran the event loop, whose work after it would otherwise read as the test's (a `beforeAll` timer's `expect(promise).resolves`, /gstack-ship pass 2). An `onTestFinished` callback registered in such work is registered outside the marks' context, since Bun would never end it otherwise.
 * The count at the end exists because Bun's report shows a test that its `retry` or `repeats` option ran again as one test case with its last attempt's result: each attempt enters the test once more, so the run learns from the count that Bun ran the test again (Cycle 0156 /gstack-ship pass 3). Bun runs the preload's `afterAll` after the test file's own (Bun 1.4.5). When an `afterEach` hook of the file fails, Bun skips the preload's, and the test's `onTestFinished` callbacks too, so the window stays open until the guard registered before the file's next `beforeAll` or `afterAll` hook closes it ({@link replaceBunTestFunctions}): a pause there reads outside the test, and no count is written, so the run attributes none of its stops (Cycle 0157, review round and /gstack-ship pass 1). When the marks registered an `onTestFinished` callback of the test apart ({@link OtherTimersMarks.hasRegisteredApart}), the `afterAll` writes {@link BUN_TEST_CALLBACK_APART_MARKER} instead of the count: Bun ended that callback where Bun alone could wait for its `done` and time the test out, so the result Bun's report shows is unconfirmed, and the run attributes none of its stops either (/gstack-ship pass 3, Codex structured review).
 * The window is kept only while the bootstrap can make sure of three functions of `bun:test`: no module that ran before it could have taken Bun's own (asked before, {@link couldEarlierModulesHoldBunTestFunctions}), it replaces them at preload, and the check it returns confirms, once the test file loaded, that the test file imports the replacements. Otherwise nothing is marked, or the marks stop, so no callback can register an `onTestFinished` callback in their context, which Bun would never end, and the run reads no window.
 * When it runs: once, at preload, from {@link holdTestsUntilReleased}, after the hold's `beforeAll` was registered; the hooks then run around every test Bun runs, and the `afterAll` once after the last.
 *
 * @param bunTest - The `bun:test` module, `undefined` outside Bun.
 * @param entriesFile - Gives the file the run's release named for the count; `undefined` while the hold was not released with one, and then no count is written.
 * @returns The window the hooks keep, with the check of the test file's imports ({@link TestWindowKeeper}); else why none is kept ({@link BunTestWindowAbsence}): a timer function could not be replaced, Bun refused one of the hooks, or one of the three functions of `bun:test` could not be replaced, so the run reads no window and attributes no stop of the run to the cited test.
 * @example
 * ```ts
 * keepTestWindow(bunTest, () => entriesFile) // => { testWindow: { insideTest: false, testsEntered: 0, read }, confirmImports }; the window reads { insideTest: true, testsEntered: 1 } while the first test runs; the release's file holds '2' once a test that ran twice ended
 * keepTestWindow(bunTest, () => entriesFile) // => a window as above; the release's file holds 'callback-apart' once a test that registered an onTestFinished callback in another timer's work ended
 * ```
 */
function keepTestWindow(
  bunTest: object | undefined,
  entriesFile: () => string | undefined,
): TestWindowKeeper | BunTestWindowAbsence {
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const marks = markOtherTimersWork(testWindow)
  // Without the marks a pause in another timer's work would read as the cited test's, so no window is kept.
  if (marks === undefined) return 'a timer function could not be replaced'
  const {
    beginsInOtherWork,
    hasRegisteredApart,
    isOtherTimersWork,
    isOwnerUnknown,
  } = marks
  /** Whether the running test itself began in other work (another timer's, or a callback that fired before it and ran the event loop), which its own work then cannot be told from. */
  let beganInOtherWork = false
  /** Whether a window stayed open past its test, since an `afterEach` hook of the file failed and Bun skipped the preload's. */
  let wasLeftOpen = false
  const hooks = {
    beforeEach: function enterTest(): void {
      beganInOtherWork = beginsInOtherWork()
      testWindow.insideTest = true
      testWindow.testsEntered += 1
    },
    afterEach: function leaveTest(): void {
      testWindow.insideTest = false
    },
    afterAll: function writeTestsEntered(): void {
      const file = entriesFile()
      // A hold never released with a file let no stop pause that the run could attribute, and a window an afterEach hook's failure left open told no pause after the test from the test's own until the guard closed it.
      if (file === undefined || testWindow.insideTest || wasLeftOpen) return
      // A callback registered apart may have ended where Bun alone would wait for its done, so the marker stands for the count: the result is unconfirmed whatever the attempts.
      const written = hasRegisteredApart()
        ? BUN_TEST_CALLBACK_APART_MARKER
        : String(testWindow.testsEntered)
      try {
        writeTestsEnteredFile(file, written)
      } catch {
        // A count that was not written is one the run cannot read, and it then attributes no stop of the run to the cited test.
      }
    },
  }
  const areRegistered = Object.entries(hooks).every(([name, hook]) =>
    registerTestHook(bunTest, name, hook),
  )
  // A hook Bun refused leaves a window that could open without closing, or a count never written, so none is kept.
  if (!areRegistered || bunTest === undefined) {
    marks.stop()
    return 'a hook was refused'
  }
  // Registered after the window's own hooks, so the preload's hooks get Bun's own functions; a beforeAll or afterAll hook runs while no test does.
  const replaced = replaceBunTestFunctions(
    bunTest,
    marks,
    function closeLeftOpenWindow() {
      wasLeftOpen ||= testWindow.insideTest
      testWindow.insideTest = false
    },
  )
  // A function the bootstrap could not replace leaves a hook it cannot guard or a callback Bun would never end, so none is kept.
  if (replaced === undefined) {
    marks.stop()
    return 'a bun:test function could not be replaced'
  }
  return {
    testWindow: Object.assign(testWindow, {
      read: (): BunTestWindow | undefined =>
        testWindow.insideTest && (beganInOtherWork || isOwnerUnknown())
          ? undefined
          : {
              insideTest: testWindow.insideTest && !isOtherTimersWork(),
              testsEntered: testWindow.testsEntered,
            },
    }),
    confirmImports: async () => {
      const isConfirmed = await importsReplacedFunctions(replaced)
      // A test file that imports Bun's own functions could register a callback in the marks' context, which Bun would never end, or a hook the guard misses.
      if (!isConfirmed) {
        marks.stop()
        restoreFunctions(replaced)
      }
      return isConfirmed
    },
  }
}

/**
 * Holds the test file's tests in a preload `beforeAll` until the debugger releases them, and keeps the hold under the run's own global name ({@link bunTestHoldGlobalName}), not enumerable, so the test's code neither lists nor sets it. The hold also keeps the cited test's window ({@link keepTestWindow}), whose count of the tests Bun entered is written into the file the release names once the tests ended.
 *
 * Why it exists: Bun has no paused entry like Node's `--inspect-brk`, and a stop armed before Bun loads its file can silently never pause ("Breakpoint for given location already exists", Cycle 0156 probe). The hook runs once Bun has loaded the test file and the library code it imports, before its first test: the run arms the first declared stop then, and calls the hold's `release` through the debugger once the stop is verified.
 * When it runs: once, at preload, in the launched process, after the debugger attached. `bun test` exposes its hooks through `bun:test`, which is read with `process.getBuiltinModule` so the bundle imports no module Node lacks. Outside `bun test` nothing is held and no hold is installed: Node has no `bun:test`, and Bun's `bun run` has it but refuses its hooks.
 * The wait is a promise the release settles, never a timer: a test file that installs fake timers while it loads cannot stop the release, and the test's own timeout (`--timeout`) still bounds a hold nobody releases.
 * Before the hold reads as reached, the hook confirms that the loaded test file imports the functions of `bun:test` that the window needs replaced, and drops the window otherwise ({@link keepTestWindow}), so the run never reads a window that check refused. A hold without a window records why on the hold (`testWindowAbsence`, {@link BunTestWindowAbsence}), which the run reads in the window's place.
 *
 * @param token - The run's hold token.
 * @example
 * ```ts
 * holdTestsUntilReleased('0f3c…') // the first test waits until globalThis.__codebookBunTestHold_0f3c….release() runs
 * ```
 */
function holdTestsUntilReleased(token: string): void {
  // The promise's executor runs at once, so the resolver is set before anything can call the release.
  let releaseTests: (() => void) | undefined
  /** The file the run's release named for the count of the tests Bun entered, which the window's `afterAll` writes ({@link keepTestWindow}). */
  let entriesFile: string | undefined
  /** The window kept from the preload on, set once the hook below is registered. */
  let keeper: TestWindowKeeper | undefined
  const released = new Promise<void>((resolve) => {
    releaseTests = resolve
  })
  const hold: BunTestHold = {
    reached: false,
    release: (countFile) => {
      entriesFile ??= countFile
      releaseTests?.()
    },
  }
  const bunTest = process.getBuiltinModule('bun:test')
  // Asked before anything is marked or replaced: a function such a module took stays Bun's own, which no replacement reaches.
  const earlierModules = couldEarlierModulesHoldBunTestFunctions()
  /** The timeouts switched off; none where such a module may register the tests with Bun's own function. */
  const untimed =
    bunTest !== undefined && earlierModules === undefined
      ? switchOffOwnTimeouts(bunTest, REPOSITORY_RUN_TIMEOUT_MS)
      : undefined
  const isHeld = registerTestHook(
    bunTest,
    'beforeAll',
    async function holdUntilReleased(): Promise<void> {
      // The test file has loaded and no test has run, so nothing is marked yet: a window the check refuses is dropped before the run can read it.
      if (keeper !== undefined && !(await keeper.confirmImports())) {
        hold.testWindow = undefined
        hold.testWindowAbsence = 'bun:test imported before the bootstrap'
      }
      const isTestImported =
        untimed !== undefined &&
        (await importsReplacedFunctions([
          { name: 'test', replacement: untimed.replacement },
        ]))
      hold.ownTimeoutOf = isTestImported
        ? untimed.ownTimeoutOf
        : () => earlierModules ?? 'bun:test imported before the bootstrap'
      hold.reached = true
      await released
    },
  )
  // No test runs in Node or outside `bun test`, so there is none to hold.
  if (!isHeld) return
  const kept = earlierModules ?? keepTestWindow(bunTest, () => entriesFile)
  // A window the bootstrap could not keep leaves its reason on the hold instead.
  if (typeof kept === 'string') hold.testWindowAbsence = kept
  else {
    keeper = kept
    hold.testWindow = kept.testWindow
  }
  // Installed only once the hook is, so a process that holds nothing has no hold for the run's release to find.
  Object.defineProperty(globalThis, bunTestHoldGlobalName(token), {
    value: hold,
    enumerable: false,
    configurable: true,
  })
}

// Only the launched process opens the inspector and holds its tests: a process the test starts that inherited INSPECTOR_OWNER_ENV naming another pid does neither.
if (claimLaunchedProcess(INSPECTOR_OWNER_ENV)) {
  const token = takeHoldToken()
  openInspectorAndWait(BOOTSTRAP_FILE_NAME)
  if (token !== undefined) holdTestsUntilReleased(token)
}
