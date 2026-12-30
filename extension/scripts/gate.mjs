// Runs the exact-HEAD gate behind `pnpm gate`: what a delivery has to pass before merge that CI does not prove for the same
// files, on a clean committed tree that holds the newest `main`, with the Node of `.node-version`, the Bun of
// `.bun-version` and the pnpm of `extension/package.json`'s `packageManager`.
//
//   pnpm --dir extension gate                 every check; logs under artifacts/gate/<short HEAD>/
//   pnpm --dir extension gate --out <folder>  logs in <folder>
//   pnpm --dir extension gate --allow-dirty   also on uncommitted changes or without the newest main (a trial run, not a
//                                             gate; 05-package-tests then tries the commit's files on the changed build)
//   pnpm --dir extension gate --silence-seconds <n>  end a check silent this long (default 600)
//
// CI proves types, lint, duplication, dead code, import cycles, the Reader DOM checks, the measured health and the
// compaction hook for the same pull request; `merge-pr.mjs` asks for those workflows, and `workflowPins.test.mjs` names the
// command of each. The gate keeps what CI does not run: the suite on this system, and the script tests.
//
// A check starts as soon as the checks it needs have passed (GATE_CHECKS), so the suite and the script tests run side
// by side; the package test among them empties `extension/dist`, so they run in a second checkout of HEAD,
// `<logs>/package-checkout`, with a copy of the build, which is taken away at every end. When tests of the suite or of
// the scripts failed, their files run once more, alone, after every other check has ended (`<check>-alone.log`): one
// that passes then failed for the load and counts as passed, unless the branch changed it.
//
// Exit 0: every check passed and HEAD did not move. Exit 1: a check failed, or HEAD or the tree changed during the
// run. Exit 2: refused before any check, because Node, pnpm or Bun differ from the pins or a pin file cannot be read,
// the checkout has changes, the branch lacks the newest main, NODE_OPTIONS holds a test runner option, or an option is
// unknown. Each check's output goes to its own log; stdout gets one line per check as it ends and the verdict, and
// `summary.txt` the same in the order of the checks. A check that prints nothing for the silence bound has its whole
// process tree ended and counts as exit 124; one that was not started because a check it needs did not pass counts as
// exit 125; the suite counts as exit 3 when it exits 0 without the test runner's summary of a run with tests and no
// failed or cancelled test, and as exit 2 when the compiled tests are not those of the sources or changed during the
// run; SIGINT, SIGTERM or SIGHUP to the gate ends the running checks' trees and exits 130, 143 or 129.
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import {
  appendFile,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { createResettingTimer } from './utils/createResettingTimer.mjs'
import { describeGateCheckout } from './utils/describeGateCheckout.mjs'
import { endChildrenOnSignal } from './utils/endChildrenOnSignal.mjs'
import { endProcessTree } from './utils/endProcessTree.mjs'
import { isRunAsScript } from './utils/isRunAsScript.mjs'
import { listCheckoutChanges } from './utils/listCheckoutChanges.mjs'
import { openOwnCheckout } from './utils/openOwnCheckout.mjs'
import { plainOutputEnvironment } from './utils/plainOutputEnvironment.mjs'
import { readRunSummary } from './utils/readRunSummary.mjs'
import { runFailedFilesAlone } from './utils/runFailedFilesAlone.mjs'
import {
  assertUnfilteredSuite,
  changedNames,
  hashCompiled,
  listCompiledTests,
  shown,
} from './utils/suiteGuards.mjs'

const extension = fileURLToPath(new URL('../', import.meta.url))
const repository = join(extension, '..')

/**
 * The gate's checks. Each is a package script (`pnpm <script>` in `extension/`), run in a checkout of its own when it is
 * marked `ownCheckout`, or the suite. `after` names the checks above it that have to pass before it starts; a check without
 * one starts with the gate.
 */
export const GATE_CHECKS = [
  { name: '01-format-check', script: 'format:check' },
  { name: '02-health-static', script: 'health:static' },
  { name: '03-build', script: 'build' },
  // Every test on this system, without coverage: CI scores the measured health.
  { name: '04-suite', suite: true, after: ['03-build'] },
  // Beside the suite, whose build it takes a copy of: the package test empties `extension/dist` and builds it anew.
  {
    name: '05-package-tests',
    script: 'test:package',
    ownCheckout: true,
    after: ['03-build'],
  },
]

/** Exit code of a refusal before any check. */
const REFUSED_EXIT_CODE = 2
/** How long a check may print nothing before its process tree is ended (seconds). The longest quiet step of a passing check is the compiler, which says nothing until it is done: 27 s on a quiet Mac, but 278 s were measured at load 54 to 79. */
const DEFAULT_SILENCE_SECONDS = 600
/** The exit code a check gets when the silence bound ended it, as `timeout(1)` reports a command it ended. */
const SILENT_EXIT_CODE = 124
/** The exit code of a check that was not started, because one it needs did not pass. */
const NOT_STARTED_EXIT_CODE = 125
/** The exit code of the test runner when tests failed; only such a run gets a second look. */
const FAILED_TESTS_EXIT_CODE = 1
/** The exit code of a suite whose run proves nothing about the sources: other compiled tests than sources, or a build during the run. */
const UNPROVEN_SUITE_EXIT_CODE = 2
/** The exit code the suite gets when it exited 0 but its log holds no summary of a passed test run. */
const MISSING_SUITE_EXIT_CODE = 3
/** What the test runner gets before the names of the test files; {@link suiteVerdict} and {@link runFailedFilesAlone} read the text of this reporter. */
const TEST_RUNNER_ARGUMENTS = ['--test', '--test-reporter=spec']
/** How long one test may take in the suite and in the script tests: the limits of the package scripts `test` and `test:package`. */
const SUITE_TEST_TIMEOUT_MS = 180_000
const SCRIPT_TEST_TIMEOUT_MS = 240_000
/** The folder of the second checkout, in the gate's output folder. */
const OWN_CHECKOUT_FOLDER = 'package-checkout'
/** How long `git fetch` may take before the gate refuses (ms): a stalled network must not hold it. */
const FETCH_TIMEOUT_MS = 120_000

/**
 * Reads the versions the repository pins: Node from the root `.node-version`, Bun (the formatter of the format check)
 * from the root `.bun-version`, which the Format workflow installs too, and pnpm from `extension/package.json`'s
 * `packageManager` (its integrity suffix dropped).
 * Called by {@link main} before any check, and by tests with a folder of their own.
 * @param root - The repository's root.
 * @returns `{ node, pnpm, bun }` as written there, for example `{ node: '24.22.1', pnpm: '12.4.2', bun: '1.4.4' }`.
 * @throws When a pin file or the manifest cannot be read, or `packageManager` names no pnpm version, with a sentence
 * naming it, which {@link main} prints as a refusal.
 * @example
 * await readPins('/work/codebook') // => { node: '24.22.1', pnpm: '12.4.2', bun: '1.4.4' }
 */
export async function readPins(root) {
  const node = await readPinFile(root, '.node-version')
  const bun = await readPinFile(root, '.bun-version')
  let packageManager
  try {
    ;({ packageManager } = JSON.parse(
      await readFile(join(root, 'extension/package.json'), 'utf8'),
    ))
  } catch (error) {
    throw new Error(
      `extension/package.json cannot be read (${error.code ?? error.message}).`,
    )
  }
  const pnpm = /^pnpm@([^+]+)/.exec(String(packageManager))?.[1]
  // Without a pin, an unreadable running pnpm (`undefined`) would equal it and pass as a match.
  if (pnpm === undefined)
    throw new Error(
      'extension/package.json names no pnpm version in packageManager.',
    )
  return { node, pnpm, bun }
}

/**
 * Reads one version pin file of the repository's root, trimmed; called by {@link readPins}.
 * @param root - The repository's root.
 * @param name - The pin file, `.node-version` or `.bun-version`.
 * @returns The version as written, for example `'1.4.4'`.
 * @throws When the file cannot be read, with a sentence naming it, so the gate refuses instead of failing on a raw error.
 * @example await readPinFile('/work/codebook', '.bun-version') // => '1.4.4'
 */
async function readPinFile(root, name) {
  try {
    return (await readFile(join(root, name), 'utf8')).trim()
  } catch (error) {
    throw new Error(`${name} cannot be read (${error.code ?? error.message}).`)
  }
}

/**
 * Says which running tool differs from its pin, one sentence each, so the gate refuses before it runs a check on an
 * unpinned toolchain (an editor's or a version manager's own Node, say).
 * Called by {@link main} with `process.versions.node` and the pnpm and Bun versions {@link readRunningVersion} found.
 * @param pins - The pinned versions ({@link readPins}).
 * @param running - The versions running now; `pnpm` or `bun` is `undefined` when it could not be read.
 * @returns The refusal sentences; empty when all three match.
 * @example
 * pinMismatches({ node: '24.22.1', pnpm: '12.4.2', bun: '1.4.4' }, { node: '24.21.0', pnpm: '12.4.2', bun: '1.4.4' })
 * // => ['Node 24.21.0 runs here, but .node-version pins 24.22.1.']
 */
export function pinMismatches(pins, running) {
  const sentences = []
  if (running.node !== pins.node)
    sentences.push(
      `Node ${running.node} runs here, but .node-version pins ${pins.node}.`,
    )
  if (running.pnpm !== pins.pnpm)
    sentences.push(
      `pnpm ${running.pnpm ?? 'of an unknown version'} runs here, but extension/package.json pins ${pins.pnpm}.`,
    )
  if (running.bun !== pins.bun)
    sentences.push(
      `Bun ${running.bun ?? 'of an unknown version'} runs here, but .bun-version pins ${pins.bun}.`,
    )
  return sentences
}

/**
 * Reads the version of the pnpm the checks will run: the one that started this script (`npm_config_user_agent`), else
 * the `pnpm` on the path, asked in `extension/` so that its `packageManager` applies.
 * @returns The version, for example `'12.4.2'`, or `undefined` when no pnpm answers.
 * @example readRunningPnpm() // => '12.4.2'
 */
function readRunningPnpm() {
  const fromAgent = /\bpnpm\/(\S+)/.exec(
    process.env.npm_config_user_agent ?? '',
  )?.[1]
  if (fromAgent !== undefined) return fromAgent
  return readRunningVersion('pnpm')
}

/**
 * Asks a tool on the checks' path for its version, in `extension/` as the package scripts run it; called by
 * {@link readRunningPnpm} and by {@link main} for the Bun of the format check.
 * @param tool - The command, `pnpm` or `bun`.
 * @returns The version it prints, for example `'1.4.4'`, or `undefined` when it is missing or fails.
 * @example readRunningVersion('bun') // => '1.4.4'
 */
function readRunningVersion(tool) {
  const answer = spawnSync(tool, ['--version'], {
    cwd: extension,
    encoding: 'utf8',
    env: checkEnvironment(),
  })
  return answer.status === 0 ? answer.stdout.trim() : undefined
}

/**
 * Says that the branch lacks the newest `main`, after fetching it.
 *
 * Why: CI tries GitHub's merge of the branch into `main`, whose files are the branch's own only when the branch holds the
 * newest `main`; without that the gate and CI prove two different trees.
 * Called by {@link main} before any check, and by tests with a repository of their own.
 * @param root - The gated checkout.
 * @returns The refusal sentence, or `undefined` when HEAD holds `origin/main`.
 * @example describeMissingMain('/work/codebook') // => 'this branch lacks the newest main; bring it up to date (git merge origin/main), …'
 */
export function describeMissingMain(root) {
  const git = (...args) =>
    spawnSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      // A fetch has to fail instead of waiting for a password.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      timeout: FETCH_TIMEOUT_MS,
    })
  const fetched = git('fetch', '--quiet', 'origin', 'main')
  if (fetched.status !== 0)
    return `origin/main cannot be fetched, so nobody knows whether this branch holds the newest main (${fetched.stderr?.trim() || fetched.error?.message}).`
  const { status, stderr } = git(
    'merge-base',
    '--is-ancestor',
    'origin/main',
    'HEAD',
  )
  if (status === 0) return undefined
  // Exit 1 is Git's plain no; any other code is a failure of its own.
  return status === 1
    ? 'this branch lacks the newest main; bring it up to date (git merge origin/main), so that CI and the gate try the same files.'
    : `Git cannot compare this branch with origin/main (${stderr.trim()}).`
}

/**
 * Reads which files the branch changed since it left `main`; called by {@link runSuite} and {@link runPackageTests} for their second looks.
 * @param root - The gated checkout.
 * @returns The changed paths from the repository's root, or `undefined` when there is no merge base with `origin/main` or Git fails.
 * @example readChangedFiles('/work/codebook') // => ['extension/scripts/gate.mjs']
 */
function readChangedFiles(root) {
  const git = (...args) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  const base = git('merge-base', 'origin/main', 'HEAD')
  if (base.status !== 0) return undefined
  const diff = git(
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    base.stdout.trim(),
    'HEAD',
  )
  return diff.status === 0 ? diff.stdout.split('\0') : undefined
}

/**
 * The environment of every check: the running Node first on the path (so a child's `node` is the pinned one, whatever a
 * version manager's shim would pick), an English locale (the Mac's default `en_NZ` changes the time and Wiki texts some
 * tests read), no `FORCE_COLOR` (colour would hide the runners' counts), and no context of a test runner above, under
 * which `node --test` would print no summary of its own.
 * @returns A copy of `process.env` with those changes.
 * @example checkEnvironment().LANG // => 'en_US.UTF-8'
 */
function checkEnvironment() {
  const { NODE_TEST_CONTEXT, ...environment } = plainOutputEnvironment(
    process.env,
  )
  return {
    ...environment,
    PATH: [dirname(process.execPath), environment.PATH ?? ''].join(delimiter),
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
  }
}

/**
 * Runs one command to its end with its output in `logPath`, never rejecting; ends its whole process tree when it prints
 * nothing for `silenceMs`, and when the gate gets SIGINT, SIGTERM or SIGHUP ({@link endChildrenOnSignal}).
 * Why: a check that hangs would hold the gate forever, and a check left running after the gate was ended keeps
 * rebuilding `extension/dist` under the next run. Called by {@link runCheck}, {@link runSuite} and
 * {@link runPackageTests}, and by tests.
 * @param command - `{ file, args, cwd, environment }` of the process to start; `environment` holds variables it gets besides {@link checkEnvironment}.
 * @param logPath - The log file that receives its stdout and stderr.
 * @param silenceMs - How long it may print nothing.
 * @param options.isAppended - Whether the log already holds what earlier commands of the same check printed; the command's own line then stands before its output.
 * @returns Its exit code: {@link SILENT_EXIT_CODE} when the silence bound ended it, `127` when it could not start, `1` when a signal ended it.
 * @example await runCommand({ file: 'pnpm', args: ['build'], cwd: extension }, '/tmp/gate/03-build.log', 600_000) // => 0
 */
export async function runCommand(
  command,
  logPath,
  silenceMs,
  { isAppended = false } = {},
) {
  const log = createWriteStream(logPath, { flags: isAppended ? 'a' : 'w' })
  if (isAppended) log.write(`$ ${[command.file, ...command.args].join(' ')}\n`)
  const code = await new Promise((settle) => {
    let child
    const endTree = () =>
      endProcessTree(child, {
        platform: process.platform,
        environment: process.env,
      })
    // Registered before the check starts, so a signal right after the start cannot end the gate alone and leave the check running.
    const releaseSignalEnd = endChildrenOnSignal(endTree)
    child = spawn(command.file, command.args, {
      cwd: command.cwd,
      env: { ...checkEnvironment(), ...command.environment },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let wasSilent = false
    const silence = createResettingTimer(silenceMs, () => {
      wasSilent = true
      log.write(
        `\nGate: no output for ${silenceMs / 1000} s; the check's process tree was ended.\n`,
      )
      void endTree()
    })
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', () => silence.reset())
      stream.pipe(log, { end: false })
    }
    child.once('error', (error) => {
      log.write(`${error.message}\n`)
      silence.stop()
      releaseSignalEnd()
      settle(127)
    })
    child.once('close', (exitCode) => {
      silence.stop()
      releaseSignalEnd()
      settle(wasSilent ? SILENT_EXIT_CODE : (exitCode ?? 1))
    })
  })
  await new Promise((done) => log.end(done))
  return code
}

/**
 * Runs one of {@link GATE_CHECKS}: the suite, a package script in a checkout of its own, or a package script in `extension/`.
 * Called by {@link runGate} for each check.
 * @param check - One of {@link GATE_CHECKS}.
 * @param logPath - The log file of the check.
 * @param run.head - The gated commit.
 * @param run.silenceMs - How long the check may print nothing.
 * @returns `{ code, lookAgain }`: the check's exit code ({@link runCommand}), and for a check whose tests failed its second look ({@link runSuite}, {@link runPackageTests}).
 * @example await runCheck(GATE_CHECKS[0], '/tmp/gate/01-format-check.log', { head, silenceMs: 600_000 }) // => { code: 0 }
 */
async function runCheck(check, logPath, { head, silenceMs }) {
  if (check.suite) return runSuite(repository, logPath, silenceMs)
  if (check.ownCheckout)
    return runPackageTests({
      root: repository,
      head,
      script: check.script,
      logPath,
      silenceMs,
    })
  return {
    code: await runCommand(
      { file: 'pnpm', args: [check.script], cwd: extension },
      logPath,
      silenceMs,
    ),
  }
}

/** The source of a compiled test as the runner names it. @example suiteSourceOf('dist/tests/amount.test.js') // => 'extension/src/tests/amount.test.ts' */
function suiteSourceOf(file) {
  const name = /^dist\/tests\/([\w.-]+)\.test\.js$/.exec(file)?.[1]
  return name === undefined ? undefined : `extension/src/tests/${name}.test.ts`
}

/** The source of a script test as the runner names it, which is the file itself. @example scriptTestSourceOf('scripts/tests/gate.test.mjs') // => 'extension/scripts/tests/gate.test.mjs' */
function scriptTestSourceOf(file) {
  return /^scripts\/tests\/[\w.-]+\.test\.mjs$/.test(file)
    ? `extension/${file}`
    : undefined
}

/** Names the log of the runs alone beside a check's own log. @example aloneLogOf('/tmp/gate/04-suite.log') // => '/tmp/gate/04-suite-alone.log' */
function aloneLogOf(logPath) {
  return logPath.replace(/\.log$/, '-alone.log')
}

/** A command in a package's folder with the package's own tools on the path, as a package script has them. @example inPackage('/work/codebook/extension', 'sh', ['-c', 'tsc --version']).cwd // => '/work/codebook/extension' */
function inPackage(packageRoot, file, args) {
  return {
    file,
    args,
    cwd: packageRoot,
    environment: {
      PATH: [
        join(packageRoot, 'node_modules/.bin'),
        checkEnvironment().PATH,
      ].join(delimiter),
    },
  }
}

/** The command that runs test files of a package. @example testRunOf('/work/codebook/extension', ['dist/tests/amount.test.js'], 180_000).args // => ['--test', '--test-reporter=spec', '--test-timeout=180000', 'dist/tests/amount.test.js'] */
function testRunOf(packageRoot, tests, timeoutMs) {
  return inPackage(packageRoot, process.execPath, [
    ...TEST_RUNNER_ARGUMENTS,
    `--test-timeout=${timeoutMs}`,
    ...tests,
  ])
}

/**
 * Runs every compiled test file of a checkout once, without coverage, and holds the run to what {@link listCompiledTests} and {@link hashCompiled} say of the build.
 *
 * Why: a test left over from a removed source, or a build while the tests run, would make the result one of other sources.
 * Called by {@link runCheck}, and by tests with a checkout of their own.
 * @param root - The checkout; its `extension/dist` holds the finished build.
 * @param logPath - The log file of the check.
 * @param silenceMs - How long the runner may print nothing.
 * @returns `{ code, lookAgain }`: the runner's exit code ({@link runCommand}), or {@link UNPROVEN_SUITE_EXIT_CODE} with the reason in the log; `lookAgain`, only when tests failed, is the second look at their files ({@link runFailedFilesAlone}).
 * @example await runSuite('/work/codebook', '/tmp/gate/04-suite.log', 600_000) // => { code: 0 }
 */
export async function runSuite(root, logPath, silenceMs) {
  const packageRoot = join(root, 'extension')
  const aloneLog = aloneLogOf(logPath)
  // The runs alone of an earlier gate on this commit say nothing about this one.
  await rm(aloneLog, { force: true })
  let tests
  try {
    tests = await listCompiledTests(packageRoot)
  } catch (error) {
    await writeFile(logPath, `Gate: ${error.message}\n`)
    return { code: UNPROVEN_SUITE_EXIT_CODE }
  }
  const compiled = await hashCompiled(packageRoot)
  const code = await runCommand(
    testRunOf(packageRoot, tests, SUITE_TEST_TIMEOUT_MS),
    logPath,
    silenceMs,
  )
  const changed = changedNames(compiled, await hashCompiled(packageRoot))
  if (changed.length > 0) {
    await appendFile(
      logPath,
      `\nGate: compiled files changed while the suite ran: ${shown(changed)}.\n`,
    )
    return { code: UNPROVEN_SUITE_EXIT_CODE }
  }
  if (code !== FAILED_TESTS_EXIT_CODE) return { code }
  const lookAgain = async () =>
    runFailedFilesAlone({
      logs: [await readFile(logPath, 'utf8')],
      sourceOf: suiteSourceOf,
      changedFiles: readChangedFiles(root),
      isSource: (path) => existsSync(join(root, path)),
      runAlone: (test) =>
        runCommand(
          testRunOf(packageRoot, [test], SUITE_TEST_TIMEOUT_MS),
          aloneLog,
          silenceMs,
          { isAppended: true },
        ),
    })
  return { code, lookAgain }
}

/**
 * Runs the script tests in a second checkout of the gated commit ({@link openOwnCheckout}), with an install of its own and a copy of the finished build, and everything they print in one log.
 *
 * Why a copy: the compiler would make the same files from the same commit once more, which takes minutes on a busy machine, where copying them takes seconds.
 * Why it runs the commands of the package script one by one: `test:package` is two runs of the test runner joined by `&&`, and the second one, `package.test.mjs`, does not run when the first one failed. Each has a result here, so a second look at the files of the first cannot pass for the second.
 * Called by {@link runCheck} for a check marked `ownCheckout`, and by tests with a repository of their own.
 * @param input.root - The gated checkout; its `extension/dist` holds the finished build.
 * @param input.head - The gated commit.
 * @param input.script - The package script whose commands run.
 * @param input.logPath - The log file of the check; the second checkout stands beside it.
 * @param input.silenceMs - How long a step may print nothing.
 * @returns `{ code, lookAgain }`: the exit code of the first step that failed, or 0; `lookAgain`, only when nothing but tests failed, is the second look at their files. The checkout stays for it and goes with its end; without it the checkout is gone already.
 * @example await runPackageTests({ root: repository, head, script: 'test:package', logPath: '/tmp/gate/05-package-tests.log', silenceMs: 600_000 }) // => { code: 0 }
 */
export async function runPackageTests({
  root,
  head,
  script,
  logPath,
  silenceMs,
}) {
  const checkout = join(dirname(logPath), OWN_CHECKOUT_FOLDER)
  const packageRoot = join(checkout, 'extension')
  const aloneLog = aloneLogOf(logPath)
  // Each step adds to the log, so what an earlier gate on this commit wrote goes first.
  await writeFile(logPath, '')
  await rm(aloneLog, { force: true })
  const own = await openOwnCheckout({
    repository: root,
    checkout,
    head,
    runStep: (step, log = logPath) =>
      runCommand(step, log, silenceMs, { isAppended: true }),
  })
  /** Puts a copy of the finished build into the second checkout, in the place of the one that the package test left there. */
  const takeBuild = async (log) => {
    await rm(join(packageRoot, 'dist'), { recursive: true, force: true })
    return own.run(
      {
        file: 'cp',
        args: ['-R', join(root, 'extension/dist'), packageRoot],
        cwd: checkout,
      },
      log,
    )
  }
  let isHeldForSecondLook = false
  try {
    if (own.code !== 0) return { code: own.code }
    const install = {
      file: 'pnpm',
      // Every package is in pnpm's store, since the gated checkout is installed from the same lockfile.
      args: ['install', '--offline', '--frozen-lockfile'],
      cwd: packageRoot,
      // The commit hook belongs to all checkouts together; this one is gone in a few minutes.
      environment: { CODEBOOK_SKIP_GIT_HOOKS: '1' },
    }
    const prepared = (await own.run(install)) || (await takeBuild(logPath))
    if (prepared !== 0) return { code: prepared }
    const { scripts } = JSON.parse(
      await readFile(join(packageRoot, 'package.json'), 'utf8'),
    )
    const failedRuns = []
    for (const command of scripts[script].split(' && ')) {
      const { size } = await stat(logPath)
      // A shell expands the patterns that name the test files, as it does for the package script.
      const code = await own.run(inPackage(packageRoot, 'sh', ['-c', command]))
      if (code !== 0)
        failedRuns.push({
          code,
          log: (await readFile(logPath)).subarray(size).toString('utf8'),
        })
    }
    // A run that was cut off, or could not start, is worse than failed tests and gets no second look.
    const worst =
      failedRuns.find((run) => run.code !== FAILED_TESTS_EXIT_CODE) ??
      failedRuns[0]
    if (worst === undefined) return { code: 0 }
    if (worst.code !== FAILED_TESTS_EXIT_CODE) return { code: worst.code }
    isHeldForSecondLook = true
    const lookAgain = async () => {
      try {
        if ((await takeBuild(aloneLog)) !== 0)
          return {
            passed: false,
            lines: ['no second look: the build could not be copied.'],
          }
        return await runFailedFilesAlone({
          logs: failedRuns.map((run) => run.log),
          sourceOf: scriptTestSourceOf,
          changedFiles: readChangedFiles(root),
          isSource: (path) => existsSync(join(checkout, path)),
          runAlone: (test) =>
            own.run(
              testRunOf(packageRoot, [test], SCRIPT_TEST_TIMEOUT_MS),
              aloneLog,
            ),
        })
      } finally {
        await own.close()
      }
    }
    return { code: FAILED_TESTS_EXIT_CODE, lookAgain }
  } finally {
    if (!isHeldForSecondLook) await own.close()
  }
}

/** The line of one check in the gate's output and summary, which `merge-pr.mjs` reads up to `exit=0 `; the seconds count from the gate's start. @example lineOf({ name: '03-build', code: 0, start: 0, seconds: 27 }) // => '03-build exit=0 seconds=27 start=0 end=27' */
function lineOf({ name, code, start, seconds }) {
  return `${name} exit=${code} seconds=${seconds} start=${start} end=${start + seconds}`
}

/**
 * Runs the checks of the gate, each as soon as the ones it needs have passed, and decides the verdict.
 *
 * Why: the verdict is the gate's whole purpose, so it comes from the checks' own exit codes and from HEAD and the tree
 * before and after, never from a wrapper's exit; a run whose HEAD or tree moved proves nothing about either. A failed check
 * stops no other one, except those that need it. Tests that failed get their second look only when every check has ended,
 * one check after the other, so that nothing else loads the machine.
 * Called by {@link main}, and by tests with checks and readers of their own.
 * @param input - The checks, the output folder, the reader of HEAD, the reader of the checkout's changes, the runner of
 * one check (it answers `{ code, lookAgain }`: the exit code and, when tests failed, the second look at them, which answers
 * `{ passed, lines }`), the writer of one line and, for tests, the reader of a check's log (the file's text by default) and the clock.
 * A check marked `suite` passes only with the test runner's own summary in its log ({@link suiteVerdict}).
 * @returns `{ passed, results, summary }`: `passed` is `true` only when every check exited 0 and HEAD and the changes stayed as
 * they were; `results` holds each check's `{ name, code, seconds }` and `summary` the printed lines, both in the order of the checks.
 * @example
 * await runGate({ checks: GATE_CHECKS, out, readHead, listChanges, runCheck, print: console.log })
 * // => { passed: true, results: [{ name: '01-format-check', code: 0, seconds: 1 }, …], summary: ['Checkout: clean', …] }
 */
export async function runGate({
  checks,
  out,
  readHead,
  listChanges,
  runCheck: runOne,
  print,
  readLog = (logPath) => readFile(logPath, 'utf8'),
  now = Date.now,
}) {
  const headBefore = await readHead()
  const changesAtStart = await listChanges()
  const changesBefore = changesAtStart.join('\n')
  const startedAt = now()
  const secondNow = () => Math.round((now() - startedAt) / 1000)
  // First line runGate prints: tells a real gate from an --allow-dirty trial run that writes the same folder.
  const checkoutLine = describeGateCheckout(changesAtStart)
  print(checkoutLine)

  const logOf = (check) => join(out, `${check.name}.log`)
  const ends = new Map()
  /** Waits for the checks one check needs, runs it and answers its result; `notes` are its lines before the last one. */
  const endOf = async (check) => {
    const needed = check.after ?? []
    const endsBefore = await Promise.all(needed.map((name) => ends.get(name)))
    const result = { name: check.name, start: secondNow(), notes: [] }
    const failedBefore = needed.filter(
      (_, index) => endsBefore[index]?.code !== 0,
    )
    if (failedBefore.length > 0) {
      result.notes.push(`not started: ${failedBefore.join(', ')} did not pass.`)
      result.code = NOT_STARTED_EXIT_CODE
    } else {
      try {
        Object.assign(result, await runOne(check, logOf(check)))
      } catch (error) {
        // A check that cannot even start fails alone, and the others go on.
        result.notes.push(`could not run: ${error.message}`)
        result.code = 1
      }
    }
    // The suite's verdict is the runner's own summary of the run this check made, not the check's exit code alone.
    if (result.code === 0 && check.suite) {
      const verdict = suiteVerdict(await readLog(logOf(check)).catch(() => ''))
      result.notes.push(verdict.line)
      if (!verdict.passed) result.code = MISSING_SUITE_EXIT_CODE
    }
    result.seconds = secondNow() - result.start
    if (result.lookAgain !== undefined)
      print(
        `${check.name} has failed tests; their files run once more, alone, when the other checks have ended.`,
      )
    else for (const line of linesOf(result)) print(line)
    return result
  }
  // In the order of the list, so the checks a check needs stand in the map before it asks for them.
  for (const check of checks) ends.set(check.name, endOf(check))
  const results = await Promise.all(ends.values())

  for (const result of results.filter((ended) => ended.lookAgain)) {
    const second = await result.lookAgain().catch((error) => ({
      passed: false,
      lines: [`no second look: ${error.message}.`],
    }))
    result.notes.push(...second.lines)
    if (second.passed) result.code = 0
    for (const line of linesOf(result)) print(line)
  }

  const headAfter = await readHead()
  const changesAfter = (await listChanges()).join('\n')
  const failed = results.filter((result) => result.code !== 0)
  const moved = []
  if (headAfter !== headBefore)
    moved.push(`HEAD moved from ${headBefore} to ${headAfter}.`)
  if (changesAfter !== changesBefore)
    moved.push('the checkout changed during the run.')
  const passed = failed.length === 0 && moved.length === 0
  const lastLines = [
    ...moved,
    `all checks seconds=${secondNow()}`,
    passed
      ? `GATE: pass on ${headAfter}`
      : `GATE: fail${failed.length > 0 ? ` (${failed.map((result) => result.name).join(', ')})` : ''} on ${headAfter}`,
  ]
  for (const line of lastLines) print(line)
  return {
    passed,
    results: results.map(({ name, code, seconds }) => ({
      name,
      code,
      seconds,
    })),
    summary: [checkoutLine, ...results.flatMap(linesOf), ...lastLines],
  }
}

/** The lines of one check's result: what it noted, each under its name, then {@link lineOf}. @example linesOf({ name: '04-suite', code: 125, start: 27, seconds: 0, notes: ['not started: 03-build did not pass.'] }) // => ['04-suite not started: 03-build did not pass.', '04-suite exit=125 seconds=0 start=27 end=27'] */
function linesOf(result) {
  return [
    ...result.notes.map((note) => `${result.name} ${note}`),
    lineOf(result),
  ]
}

/**
 * Judges the test suite from the log of the check that ran it: the last summary block the test runner printed.
 * Why: the suite's pass must come with proof that tests ran and none failed; a command that one day stopped running them
 * would otherwise pass the gate without one. Called by {@link runGate} for a check marked `suite` that exited 0.
 * @param log - The whole text of the check's log.
 * @returns `{ passed, line }`: `passed` is `true` only for a summary with at least one passed test and no failed or
 * cancelled test; `line` is what the gate prints after the check's name.
 * @example
 * suiteVerdict('ℹ tests 3\nℹ pass 3\nℹ fail 0\n') // => { passed: true, line: 'suite: tests=3 pass=3 fail=0 cancelled=0 skipped=0 todo=0' }
 * suiteVerdict('no tests here') // => { passed: false, line: 'suite verdict missing: …' }
 */
export function suiteVerdict(log) {
  const summary = readRunSummary(log)
  if (summary === undefined)
    return {
      passed: false,
      line: 'suite verdict missing: its log holds no summary of a test run.',
    }
  const line = `suite: tests=${summary.tests} pass=${summary.pass} fail=${summary.fail} cancelled=${summary.cancelled ?? 0} skipped=${summary.skipped ?? 0} todo=${summary.todo ?? 0}`
  // A run in which every test was skipped proves nothing ran: at least one test must have passed.
  const passed =
    summary.pass > 0 && summary.fail === 0 && (summary.cancelled ?? 0) === 0
  return {
    passed,
    line: passed
      ? line
      : `suite verdict missing: the test run counts no passed test, or a failed or cancelled one (${line}).`,
  }
}

/** Reads the commit the checkout is on. @example readHead() // => 'ad13920cd16fe8406df662eab904c56b087b843b' */
function readHead() {
  return spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: repository,
    encoding: 'utf8',
  }).stdout.trim()
}

/**
 * The command line: refuses an unknown option, a test runner option in `NODE_OPTIONS`, a toolchain that differs from the
 * pins and, without `--allow-dirty`, a checkout with changes or without the newest `main`; then runs the gate and writes
 * `summary.txt` beside the logs.
 * @returns The exit code ({@link REFUSED_EXIT_CODE} for a refusal).
 * @example await main() // => 0
 */
async function main() {
  let options
  try {
    options = parseArgs({
      options: {
        out: { type: 'string' },
        'allow-dirty': { type: 'boolean', default: false },
        'silence-seconds': {
          type: 'string',
          default: String(DEFAULT_SILENCE_SECONDS),
        },
      },
    }).values
  } catch (error) {
    console.error(`Gate refused: ${error.message}`)
    return REFUSED_EXIT_CODE
  }
  const silenceSeconds = Number(options['silence-seconds'])
  if (!Number.isInteger(silenceSeconds) || silenceSeconds < 1) {
    console.error(
      `Gate refused: --silence-seconds takes a whole number of seconds, 1 or more (got ${options['silence-seconds']}).`,
    )
    return REFUSED_EXIT_CODE
  }
  try {
    assertUnfilteredSuite(process.env)
  } catch (error) {
    console.error(`Gate refused: ${error.message}`)
    return REFUSED_EXIT_CODE
  }
  let pins
  // A missing or unreadable pin file is a refusal before any check, like a mismatch, not a crash with exit 1.
  try {
    pins = await readPins(repository)
  } catch (error) {
    console.error(`Gate refused: ${error.message}`)
    return REFUSED_EXIT_CODE
  }
  const mismatches = pinMismatches(pins, {
    node: process.versions.node,
    pnpm: readRunningPnpm(),
    bun: readRunningVersion('bun'),
  })
  if (mismatches.length > 0) {
    console.error(`Gate refused: ${mismatches.join(' ')}`)
    return REFUSED_EXIT_CODE
  }
  const changes = await listCheckoutChanges(repository)
  // The gate proves a commit, so uncommitted changes make it a trial run only, which needs its option.
  if (changes.length > 0 && !options['allow-dirty']) {
    console.error(
      `Gate refused: the checkout has changes (${changes.slice(0, 5).join(', ')}); commit them, or pass --allow-dirty for a trial run.`,
    )
    return REFUSED_EXIT_CODE
  }
  const missingMain = options['allow-dirty']
    ? undefined
    : describeMissingMain(repository)
  if (missingMain !== undefined) {
    console.error(`Gate refused: ${missingMain}`)
    return REFUSED_EXIT_CODE
  }
  const head = readHead()
  const out = resolve(
    options.out ?? join(repository, 'artifacts/gate', head.slice(0, 8)),
  )
  await mkdir(out, { recursive: true })
  const silenceMs = silenceSeconds * 1000
  const logsLine = `Logs in ${out}`
  console.log(logsLine)
  const { passed, summary } = await runGate({
    checks: GATE_CHECKS,
    out,
    readHead,
    listChanges: () => listCheckoutChanges(repository),
    runCheck: (check, logPath) => runCheck(check, logPath, { head, silenceMs }),
    print: console.log,
  })
  await writeFile(
    join(out, 'summary.txt'),
    `${[`HEAD ${head}`, logsLine, ...summary].join('\n')}\n`,
  )
  return passed ? 0 : 1
}

if (isRunAsScript(import.meta.url)) process.exitCode = await main()
