import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test, type TestContext } from 'node:test'

import { BASELINE_TIER_OFF_IMPORT_URL } from '../constants'
import { V8_BASELINE_TIER_OFF_FLAG } from '../runtimeSupport/constants'
import { launchCommandOf } from '../utils/nodeServerLaunchCommand'
import { readNodeInspectorEndpoint } from '../utils/readNodeInspectorEndpoint'

import { removeTestFolder } from './utils/removeTestFolder'

/**
 * Writes a script of the shape that lost a declared stop in Cycle 0167 (`app/lib/data.ts:296` of the development target): an async function whose `map` callback, created after an `await`, returns an object.
 * The function runs `heat` times, every closure of the callback is collected, and the `debugger` statement gives the inspector client its moment to set the breakpoints before the function runs once more.
 * The breakpoints below name its lines by number (0-based): 1 is the outer function's first statement, 4 lies inside the callback, 6 is the outer function's `return`.
 * @param heat - How often the function runs before the breakpoints are set.
 * @returns The script's text.
 * @example hotCallbackScript(20).split('\n')[4] // => '    total: String(Number(row.total ?? 0)),'
 */
function hotCallbackScript(heat: number): string {
  return [
    'async function formatRows(rows) {',
    '  const data = await Promise.resolve(rows)',
    '  const formatted = data.map((row) => ({',
    '    ...row,',
    '    total: String(Number(row.total ?? 0)),',
    '  }))',
    '  return formatted',
    '}',
    ';(async () => {',
    `  for (let call = 0; call < ${heat}; call += 1) await formatRows([{ total: 1 }, { total: 2 }])`,
    '  globalThis.gc()',
    '  globalThis.gc()',
    '  debugger',
    "  console.log('ROWS ' + JSON.stringify(await formatRows([{ total: 3 }])))",
    '})()',
  ].join('\n')
}

/** The line of the `debugger` statement in {@link hotCallbackScript} (0-based). */
const DEBUGGER_STATEMENT_LINE = 12

/** The line inside the callback of {@link hotCallbackScript} (0-based). */
const CALLBACK_LINE = 4

/** Where the client asks for a breakpoint in {@link hotCallbackScript}: the outer function's first statement, the callback, the outer function's `return`. */
const REQUESTED_BREAKPOINTS = [
  { lineNumber: 1, columnNumber: 2 },
  { lineNumber: CALLBACK_LINE, columnNumber: 4 },
  { lineNumber: 6, columnNumber: 2 },
] as const

/** How often the function runs before the breakpoints are set: enough for the callback to leave the interpreter under {@link EAGER_BASELINE_OPTION}. */
const HEAT = 20

/**
 * The V8 option every run below starts with: a function moves to baseline code as soon as it is due, not when a batch of such functions has filled.
 * Why: without it the callback's move depends on how much other code ran (the batch fills with unrelated functions), so the same script skips the stop in one process and pauses in another. A server reaches the same state by its page loads; here the option makes it certain.
 */
const EAGER_BASELINE_OPTION = '--no-baseline-batch-compilation'

/** How long one run of the script may take before the test fails instead of hanging. */
const RUN_LIMIT_MS = 20_000

/** The variables of the suite's environment every Node this file starts keeps: what Node needs to find programs, the home and temporary folders, and the locale. */
const KEPT_VARIABLES = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL'] as const

/**
 * The minimal environment of every Node this file starts: {@link KEPT_VARIABLES} from the suite's environment, plus `NODE_OPTIONS` only when a test names it.
 * Why: a V8 flag a developer keeps in `NODE_OPTIONS` (`--jitless`, `--no-sparkplug`) would change the tier the callback runs in, so the control and the switch would no longer show what Node does by itself, and `NODE_DEBUG` (`module`) and `NODE_DEBUG_NATIVE` (`WORKER`) write Node's own diagnostics to the stderr the tests below require empty; every other variable is left out, so none of them can either.
 * @param nodeOptions - The `NODE_OPTIONS` the process starts with, as Next hands options to its forked server; none when absent.
 * @returns The environment.
 * @example minimalEnvironment('--inspect=127.0.0.1:0') // => { PATH: '/usr/bin:…', HOME: '/Users/learner', …, NODE_OPTIONS: '--inspect=127.0.0.1:0' }
 */
function minimalEnvironment(nodeOptions?: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {}
  for (const name of KEPT_VARIABLES) {
    const value = process.env[name]
    // A variable the suite runs without stays absent.
    if (value !== undefined) environment[name] = value
  }
  if (nodeOptions !== undefined) environment.NODE_OPTIONS = nodeOptions
  return environment
}

/**
 * The options a node launch puts between the inspector option and the entry ({@link launchCommandOf}): Codebook's baseline switch, as a Node script run and an app's own API server with the `node` loader start it.
 * @returns The switch's options.
 * @example nodeLaunchSwitchOptions() // => ['--require', '/…/dist/runtimeSupport/baselineTierOff.js']
 */
function nodeLaunchSwitchOptions(): string[] {
  const { args } = launchCommandOf({
    workspace: '/repo',
    packageRoot: '/repo',
    entry: '/repo/script.cjs',
    loader: { kind: 'node' },
    node: { executable: process.execPath, version: process.versions.node },
  })
  // The first word is the inspector option and the last the entry.
  return args.slice(1, -1)
}

/** What one run of {@link hotCallbackScript} under the inspector showed. */
type HotCallbackRun = {
  /** The line the runtime confirmed for each requested breakpoint, in request order. */
  confirmedLines: number[]
  /** The breakpoint id the runtime gave the request inside the callback. */
  callbackBreakpointId: string
  /** Every pause after the breakpoints were set: its line and the breakpoints it names. */
  pauses: { line: number; hitBreakpoints: string[] }[]
  /** What the script printed once it ran to its end. */
  output: string
}

/**
 * Reads one field of an inspector message without trusting its shape.
 * @param value - The message or a part of it.
 * @param key - The field's name.
 * @returns The field's value; `undefined` when `value` holds no such field.
 * @example fieldOf({ lineNumber: 4 }, 'lineNumber') // => 4
 */
function fieldOf(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key)
}

/**
 * Runs {@link hotCallbackScript} in a real Node (the suite's own) with the given Node options, sets the three breakpoints at the `debugger` statement through the inspector, resumes every pause and reports which pauses came.
 * Called by the tests below; the child is ended when the test ends, also after a failure.
 * @param context - The test, for the cleanup of the child and the temporary folder.
 * @param heat - How often the function runs before the breakpoints are set.
 * @param nodeOptions - The options a launch adds before the script (`--require <preload>`, `--import <url>` or the flag itself; none for the control).
 * @param environmentNodeOptions - The `NODE_OPTIONS` the process starts with, as Next hands the baseline switch to its forked server; none when absent.
 * @returns The confirmed lines, the callback breakpoint's id, the pauses and the output.
 * @throws When the run exceeds {@link RUN_LIMIT_MS} or the inspector refuses a request.
 * @example
 * const run = await runHotCallbackScript(context, 20, ['--no-baseline-batch-compilation', '--no-sparkplug'])
 * run.pauses.map((pause) => pause.line) // => [1, 4, 6]
 */
async function runHotCallbackScript(
  context: TestContext,
  heat: number,
  nodeOptions: readonly string[],
  environmentNodeOptions?: string,
): Promise<HotCallbackRun> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-hot-callback-'))
  context.after(() => removeTestFolder(folder))
  const scriptPath = join(folder, 'hot-callback.cjs')
  await writeFile(scriptPath, hotCallbackScript(heat))
  const child = spawn(
    process.execPath,
    [...nodeOptions, '--expose-gc', '--inspect-brk=127.0.0.1:0', scriptPath],
    {
      env: minimalEnvironment(environmentNodeOptions),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  context.after(() => {
    child.kill('SIGKILL')
  })
  try {
    let inspectorOutput = ''
    return await new Promise<HotCallbackRun>((resolve, reject) => {
      const run: HotCallbackRun = {
        confirmedLines: [],
        callbackBreakpointId: '',
        pauses: [],
        output: '',
      }
      const limit = setTimeout(
        () =>
          reject(
            new Error(
              `The script did not finish within ${RUN_LIMIT_MS} ms; pauses so far: ${JSON.stringify(run.pauses)}; Node's error output: ${JSON.stringify(inspectorOutput.slice(-2_000))}`,
            ),
          ),
        RUN_LIMIT_MS,
      )
      const fail = (error: unknown): void => {
        clearTimeout(limit)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
      child.once('error', fail)
      child.stdout.on('data', (chunk: Buffer) => {
        run.output += chunk.toString()
        // The script's last statement printed its whole line: every pause it could make has been answered.
        if (/^ROWS .*\n/m.test(run.output)) {
          clearTimeout(limit)
          resolve(run)
        }
      })
      let isConnected = false
      child.stderr.on('data', (chunk: Buffer) => {
        inspectorOutput += chunk.toString()
        // Only a whole announcement line names an endpoint; a chunk may end inside the URL.
        const endpoint = readNodeInspectorEndpoint(inspectorOutput)
        if (!endpoint || isConnected) return
        isConnected = true
        const socket = new WebSocket(endpoint)
        let nextRequestId = 1
        const pendingRequests = new Map<number, (answer: unknown) => void>()
        const request = (
          method: string,
          params: object = {},
        ): Promise<unknown> =>
          new Promise((resolveRequest, rejectRequest) => {
            const id = nextRequestId
            nextRequestId += 1
            pendingRequests.set(id, (answer) => {
              const refusal = fieldOf(answer, 'error')
              if (refusal)
                rejectRequest(
                  new Error(`${method}: ${JSON.stringify(refusal)}`),
                )
              else resolveRequest(fieldOf(answer, 'result'))
            })
            socket.send(JSON.stringify({ id, method, params }))
          })
        let scriptId = ''
        let areBreakpointsSet = false
        const onPaused = async (pause: unknown): Promise<void> => {
          const frames = fieldOf(pause, 'callFrames')
          const topFrame: unknown = Array.isArray(frames)
            ? frames[0]
            : undefined
          const line = Number(
            fieldOf(fieldOf(topFrame, 'location'), 'lineNumber'),
          )
          // The `debugger` statement: the client sets its breakpoints now, after the callback ran and its closures were collected.
          if (!areBreakpointsSet && line === DEBUGGER_STATEMENT_LINE) {
            areBreakpointsSet = true
            for (const location of REQUESTED_BREAKPOINTS) {
              const answer = await request('Debugger.setBreakpoint', {
                location: { scriptId, ...location },
              })
              run.confirmedLines.push(
                Number(
                  fieldOf(fieldOf(answer, 'actualLocation'), 'lineNumber'),
                ),
              )
              if (location.lineNumber === CALLBACK_LINE)
                run.callbackBreakpointId = String(
                  fieldOf(answer, 'breakpointId'),
                )
            }
          } else if (areBreakpointsSet) {
            const hit = fieldOf(pause, 'hitBreakpoints')
            run.pauses.push({
              line,
              hitBreakpoints: Array.isArray(hit) ? hit.map(String) : [],
            })
          }
          await request('Debugger.resume')
        }
        socket.addEventListener('error', () =>
          fail(new Error('The inspector connection failed')),
        )
        socket.addEventListener('message', (event) => {
          const message: unknown = JSON.parse(String(event.data))
          const answeredId = fieldOf(message, 'id')
          if (typeof answeredId === 'number') {
            pendingRequests.get(answeredId)?.(message)
            pendingRequests.delete(answeredId)
            return
          }
          const method = fieldOf(message, 'method')
          const params = fieldOf(message, 'params')
          if (
            method === 'Debugger.scriptParsed' &&
            String(fieldOf(params, 'url')).endsWith('hot-callback.cjs')
          )
            scriptId = String(fieldOf(params, 'scriptId'))
          if (method === 'Debugger.paused') onPaused(params).catch(fail)
        })
        socket.addEventListener('open', () => {
          request('Debugger.enable')
            .then(() => request('Runtime.runIfWaitingForDebugger'))
            .catch(fail)
        })
      })
    })
  } finally {
    // The child ends with its run, so a later run of the same test starts no second inspector beside it.
    child.kill('SIGKILL')
  }
}

// Value: protects=the two launch tests below mean something: on the pinned Node the script reaches the state in which the runtime confirms the callback's breakpoint and skips it; fails_when=the suite's Node release pauses there by itself or the script no longer makes the callback run as baseline code (the message says why the switch stays); no_claim=nothing about Codebook's code; this is the runtime's own behavior, observed natively in Cycle 0167's runs 2a045cf9 and 7c0c1648
test('without the baseline switch the pinned Node confirms a stop inside a hot callback and never pauses there', async (context) => {
  // Arrange
  const nodeOptions = [EAGER_BASELINE_OPTION]
  // Act
  const run = await runHotCallbackScript(context, HEAT, nodeOptions)
  // Assert
  assert.deepEqual(run.confirmedLines, [1, 4, 6])
  assert.deepEqual(
    run.pauses.map((pause) => pause.line),
    [1, 6],
    'The suite’s Node paused the stop inside the callback without the baseline switch. Either this Node release no longer skips such a stop, or the script no longer makes the callback run as baseline code. Keep the switch either way while learners can run an affected release (24.21 to 24.23 and 26.14 were observed, Issue 423); move this control to a Node that still skips the stop.',
  )
  assert.equal(run.output.trim(), 'ROWS [{"total":"3"}]')
})

// Value: protects=a declared server stop on a line inside a callback pauses in a Next run on Node 24 and later, because the launch's import turns V8's baseline compiler off before application code runs; fails_when=the import URL no longer sets the flag (the callback's pause is missing, as in Cycle 0167) or Node refuses the import; no_claim=that Next hands the import to its forked server (observed natively on next 16.1.4, Issue 423) and that a chat declares such a stop; real Node and the real inspector run here, nothing is mocked
test('a stop inside a hot callback pauses when Node starts with the import of a Next launch', async (context) => {
  // Arrange
  const nodeOptions = [
    EAGER_BASELINE_OPTION,
    '--import',
    BASELINE_TIER_OFF_IMPORT_URL,
  ]
  // Act
  const run = await runHotCallbackScript(context, HEAT, nodeOptions)
  // Assert
  assert.deepEqual(run.confirmedLines, [1, 4, 6])
  assert.deepEqual(
    run.pauses.map((pause) => pause.line),
    [1, 4, 6],
  )
  assert.deepEqual(run.pauses[1]?.hitBreakpoints, [run.callbackBreakpointId])
  assert.equal(run.output.trim(), 'ROWS [{"total":"3"}]')
})

// Value: protects=a declared server stop on a line inside a callback pauses in the server a Next run forks, which gets the baseline switch through NODE_OPTIONS with its inspector open, where the switch also erases its own --import from NODE_OPTIONS; fails_when=the switch erases itself instead of setting the flag, or the erasure throws and Node stops before the script (the callback's pause is missing, as in Cycle 0167); no_claim=that Next forks its server this way (read in next 16.4.6's cli/next-dev.js, observed natively on next 16.1.4); real Node and the real inspector run here, nothing is mocked
test('a stop inside a hot callback pauses when the import of a Next launch reaches Node through NODE_OPTIONS with the inspector open', async (context) => {
  // Arrange
  const nodeOptions = [EAGER_BASELINE_OPTION]
  const environmentNodeOptions = `--import=${BASELINE_TIER_OFF_IMPORT_URL}`
  // Act
  const run = await runHotCallbackScript(
    context,
    HEAT,
    nodeOptions,
    environmentNodeOptions,
  )
  // Assert
  assert.deepEqual(run.confirmedLines, [1, 4, 6])
  assert.deepEqual(
    run.pauses.map((pause) => pause.line),
    [1, 4, 6],
  )
  assert.deepEqual(run.pauses[1]?.hitBreakpoints, [run.callbackBreakpointId])
  assert.equal(run.output.trim(), 'ROWS [{"total":"3"}]')
})

// Value: protects=a declared stop on a line inside a callback pauses in a Node script run, a node-server run and an app's own API server on Node 24 and later, because the node launch requires Codebook's baseline switch, which turns V8's baseline compiler off before application code runs; fails_when=the node launch drops the switch or the shipped preload no longer sets the flag (the callback's pause is missing, as in Cycle 0167), or Node refuses the preload; no_claim=that a chat declares such a stop; real Node and the real inspector run here with the options launchCommandOf builds, nothing is mocked
test('a stop inside a hot callback pauses when Node starts with the baseline switch of a node launch', async (context) => {
  // Arrange
  const nodeOptions = [EAGER_BASELINE_OPTION, ...nodeLaunchSwitchOptions()]
  // Act
  const run = await runHotCallbackScript(context, HEAT, nodeOptions)
  // Assert
  assert.deepEqual(run.confirmedLines, [1, 4, 6])
  assert.deepEqual(
    run.pauses.map((pause) => pause.line),
    [1, 4, 6],
  )
  assert.deepEqual(run.pauses[1]?.hitBreakpoints, [run.callbackBreakpointId])
  assert.equal(run.output.trim(), 'ROWS [{"total":"3"}]')
})

/**
 * Runs one script file in a real Node (the suite's own) with the given options, in the {@link minimalEnvironment}, and says how it ended.
 * Called by the worker, start-order and trace tests below; the process is killed when it outlives {@link RUN_LIMIT_MS}.
 * @param nodeOptions - The options a launch puts before the entry (none for the control).
 * @param scriptPath - The script file Node runs.
 * @param environmentNodeOptions - The `NODE_OPTIONS` the process starts with, as Next hands options to its forked server; none when absent.
 * @returns How the process ended, with everything it printed:
 * - `code: 0` after a clean exit;
 * - `code` the exit code after a failed one, or the signal's name (`SIGKILL`) when the limit ended it.
 * @example await nodeRunOf(['--require', '/ext/dist/runtimeSupport/baselineTierOff.js'], '/tmp/order/entry.cjs') // => { code: 0, stdout: 'PROMISE SEES READY true\n', stderr: '' }
 */
function nodeRunOf(
  nodeOptions: readonly string[],
  scriptPath: string,
  environmentNodeOptions?: string,
): Promise<{ code: number | string; stdout: string; stderr: string }> {
  return new Promise((resolve) =>
    execFile(
      process.execPath,
      [...nodeOptions, scriptPath],
      {
        env: minimalEnvironment(environmentNodeOptions),
        timeout: RUN_LIMIT_MS,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (error.code ?? error.signal ?? 'unknown') : 0,
          stdout,
          stderr,
        }),
    ),
  )
}

/**
 * Writes a script that starts a worker thread from a file with its own `process.execArgv`, as code that carries a loader into a worker does, and prints what happened; the worker file posts one message.
 * @param context - The test, for the cleanup of the temporary folder.
 * @returns The script's path; it prints `EXEC_ARGV <json>` for its own options, then `WORKER SAID <message>` and `WORKER EXITED <code>` when the worker ran, or `WORKER REFUSED <code>` when Node refused its options.
 * @example await workerScriptIn(context) // => '/tmp/codebook-worker-…/main.cjs'
 */
async function workerScriptIn(context: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-worker-'))
  context.after(() => removeTestFolder(folder))
  await writeFile(
    join(folder, 'worker.cjs'),
    "require('node:worker_threads').parentPort.postMessage('WORKER BODY RAN')\n",
  )
  const scriptPath = join(folder, 'main.cjs')
  await writeFile(
    scriptPath,
    [
      "const { Worker } = require('node:worker_threads')",
      "console.log('EXEC_ARGV ' + JSON.stringify(process.execArgv))",
      'try {',
      "  const worker = new Worker(require('node:path').join(__dirname, 'worker.cjs'), { execArgv: process.execArgv })",
      "  worker.once('message', (message) => console.log('WORKER SAID ' + message))",
      "  worker.once('error', (error) => console.log('WORKER FAILED ' + error.message))",
      "  worker.once('exit', (code) => console.log('WORKER EXITED ' + code))",
      '} catch (error) {',
      "  console.log('WORKER REFUSED ' + error.code)",
      '}',
    ].join('\n'),
  )
  return scriptPath
}

/**
 * Reads the options a script of {@link workerScriptIn} printed as its own `process.execArgv`.
 * @param output - What the script printed.
 * @returns The options; an empty list when the script printed none.
 * @example execArgvOf('EXEC_ARGV ["--require","/x.js"]\n') // => ['--require', '/x.js']
 */
function execArgvOf(output: string): unknown[] {
  return JSON.parse(/^EXEC_ARGV (.*)$/m.exec(output)?.[1] ?? '[]')
}

// Value: protects=code that starts a worker thread from a file with its own process.execArgv keeps running under Codebook with either form of the baseline switch: the node launch's --require of the CommonJS preload leaves process.execArgv empty once the switch erased its own entry, the Next launch's --import of the data URL puts no V8 option into it, and the worker runs its body; fails_when=the switch is passed as the V8 flag on the command line (Node then refuses the worker with ERR_WORKER_INVALID_EXEC_ARGV, the review round's finding on the first form of this fix), or the worker inherits a preload that throws or stops its body; no_claim=workers that set their own V8 options; real Node runs here
test('a worker thread started from a file with the parent’s execArgv runs its body under both forms of the baseline switch', async (context) => {
  // Arrange
  const scriptPath = await workerScriptIn(context)
  const nodeLaunchSwitch = nodeLaunchSwitchOptions()
  const nextLaunchSwitch = ['--import', BASELINE_TIER_OFF_IMPORT_URL]
  const theFlagItself = [V8_BASELINE_TIER_OFF_FLAG]
  // Act
  const nodeLaunchRun = await nodeRunOf(nodeLaunchSwitch, scriptPath)
  const nextLaunchRun = await nodeRunOf(nextLaunchSwitch, scriptPath)
  const flagRun = await nodeRunOf(theFlagItself, scriptPath)
  // Assert
  assert.deepEqual(nodeLaunchSwitch, [
    '--require',
    join(__dirname, '..', 'runtimeSupport', 'baselineTierOff.js'),
  ])
  assert.deepEqual(execArgvOf(nodeLaunchRun.stdout), [])
  assert.match(nodeLaunchRun.stdout, /^WORKER SAID WORKER BODY RAN$/m)
  assert.match(nodeLaunchRun.stdout, /^WORKER EXITED 0$/m)
  assert.deepEqual([nodeLaunchRun.code, nodeLaunchRun.stderr], [0, ''])
  assert.deepEqual(execArgvOf(nextLaunchRun.stdout), nextLaunchSwitch)
  assert.match(nextLaunchRun.stdout, /^WORKER SAID WORKER BODY RAN$/m)
  assert.match(nextLaunchRun.stdout, /^WORKER EXITED 0$/m)
  assert.deepEqual([nextLaunchRun.code, nextLaunchRun.stderr], [0, ''])
  assert.match(flagRun.stdout, /^WORKER REFUSED ERR_WORKER_INVALID_EXEC_ARGV$/m)
})

// Value: protects=a plain CommonJS entry of a Node script run or of an app's own API server with the node loader keeps Node's start order under the node launch's baseline switch: a top-level process.nextTick runs before a promise callback, as without the switch; fails_when=the node launch passes the switch with --import (the cycle's earlier form: Node then starts the entry through its asynchronous ESM start and the promise callback runs first, the ship review's High finding); no_claim=a launch that had an --import before this cycle (a node-server run's request-context preload, the tsx loader), whose start the switch does not change; real Node runs here
test('a plain CommonJS entry keeps Node’s start order when Node starts with the node launch’s baseline switch', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-start-order-'))
  context.after(() => removeTestFolder(folder))
  const entryPath = join(folder, 'order-entry.cjs')
  await writeFile(
    entryPath,
    [
      'let ready = false',
      'process.nextTick(() => { ready = true })',
      "Promise.resolve().then(() => console.log('PROMISE SEES READY ' + ready))",
    ].join('\n'),
  )
  // Act
  const withoutTheSwitch = await nodeRunOf([], entryPath)
  const withTheSwitch = await nodeRunOf(nodeLaunchSwitchOptions(), entryPath)
  // Assert
  assert.deepEqual(withoutTheSwitch, {
    code: 0,
    stdout: 'PROMISE SEES READY true\n',
    stderr: '',
  })
  assert.deepEqual(withTheSwitch, {
    code: 0,
    stdout: 'PROMISE SEES READY true\n',
    stderr: '',
  })
})

/** How next 16.4.6 (`cli/next-dev.js`) writes the inspector and memory options of `NODE_OPTIONS` for the server it forks from `node --import <switch> next dev --inspect 127.0.0.1:0`; the switch's own `--import=<url>` comes before them, since Next writes Node's options in the order it read them, the CLI's own first. */
const NEXT_SERVER_OWN_OPTIONS =
  '--max-old-space-size=4096 --enable-source-maps --inspect=127.0.0.1:0'

/**
 * Writes a script that prints the `NODE_OPTIONS` and the `process.execArgv` it starts with, as a learner's code reads them.
 * @param context - The test, for the cleanup of the temporary folder.
 * @returns The script's path; it prints `NODE_OPTIONS <value>` (`(none)` when unset) and `EXEC_ARGV <json>`.
 * @example await optionsScriptIn(context) // => '/tmp/codebook-switch-options-…/options.cjs'
 */
async function optionsScriptIn(context: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-switch-options-'))
  context.after(() => removeTestFolder(folder))
  const scriptPath = join(folder, 'options.cjs')
  await writeFile(
    scriptPath,
    [
      "console.log('NODE_OPTIONS ' + (process.env.NODE_OPTIONS ?? '(none)'))",
      "console.log('EXEC_ARGV ' + JSON.stringify(process.execArgv))",
    ].join('\n'),
  )
  return scriptPath
}

// Value: protects=the Next launch's baseline switch reaches the server Next forks and no program that server starts: it erases its own --import from NODE_OPTIONS and process.execArgv only in a process whose inspector is open (the forked server, and a process started as the pause tests start it), matching its own URL exactly in every form Node reads (--import=<url>, --import <url>, quoted), while Next's CLI, which has no inspector, keeps it for every server it forks, a restart included; fails_when=the switch stays in a debugged process's NODE_OPTIONS or execArgv (the ship review's pass 3 P1 finding), erases itself in Next's CLI (a restarted server would run without it and skip the stop again), or erases another --import; no_claim=that the flag is set (the pause tests above show it); real Node runs here
test('the Next launch’s baseline switch erases its own import only in a process whose inspector is open', async (context) => {
  // Arrange
  const scriptPath = await optionsScriptIn(context)
  const url = BASELINE_TIER_OFF_IMPORT_URL
  // Act
  const runs = {
    nextCli: await nodeRunOf(['--import', url], scriptPath),
    environmentWithoutInspector: await nodeRunOf(
      [],
      scriptPath,
      `--import=${url}`,
    ),
    forkedServer: await nodeRunOf(
      [],
      scriptPath,
      `--import=${url} ${NEXT_SERVER_OWN_OPTIONS}`,
    ),
    quotedAndSpacedForms: await nodeRunOf(
      [],
      scriptPath,
      `--import="${url}" --inspect=127.0.0.1:0 --import ${url}`,
    ),
    anotherImportStays: await nodeRunOf(
      [],
      scriptPath,
      `--import=data:text/javascript,0 --import=${url} --inspect=127.0.0.1:0`,
    ),
    onlyTheSwitchInTheEnvironment: await nodeRunOf(
      ['--inspect=127.0.0.1:0'],
      scriptPath,
      `--import=${url}`,
    ),
    commandLineWithInspector: await nodeRunOf(
      ['--inspect=127.0.0.1:0', '--import', url],
      scriptPath,
    ),
  }
  // Assert
  const printed = Object.fromEntries(
    Object.entries(runs).map(([name, run]) => [name, [run.code, run.stdout]]),
  )
  assert.deepEqual(printed, {
    nextCli: [0, `NODE_OPTIONS (none)\nEXEC_ARGV ["--import","${url}"]\n`],
    environmentWithoutInspector: [
      0,
      `NODE_OPTIONS --import=${url}\nEXEC_ARGV []\n`,
    ],
    forkedServer: [
      0,
      `NODE_OPTIONS ${NEXT_SERVER_OWN_OPTIONS}\nEXEC_ARGV []\n`,
    ],
    quotedAndSpacedForms: [
      0,
      'NODE_OPTIONS --inspect=127.0.0.1:0\nEXEC_ARGV []\n',
    ],
    anotherImportStays: [
      0,
      'NODE_OPTIONS --import=data:text/javascript,0 --inspect=127.0.0.1:0\nEXEC_ARGV []\n',
    ],
    onlyTheSwitchInTheEnvironment: [
      0,
      'NODE_OPTIONS (none)\nEXEC_ARGV ["--inspect=127.0.0.1:0"]\n',
    ],
    commandLineWithInspector: [
      0,
      'NODE_OPTIONS (none)\nEXEC_ARGV ["--inspect=127.0.0.1:0"]\n',
    ],
  })
})

// Value: protects=a CommonJS program that a debugged Next server starts with the server's own environment (a helper a route runs) keeps Node's start order: a top-level process.nextTick runs before a promise callback, as without Codebook; fails_when=the baseline switch stays in the server's NODE_OPTIONS (the child inherits --import, starts through Node's asynchronous ESM start and its promise callback runs first, the ship review's pass 3 P1 finding); no_claim=Next's own workers, which build their NODE_OPTIONS from the server's and so run without the switch too (no debugger attaches to them); real Node runs here with NODE_OPTIONS as next 16.4.6 writes it for its forked server
test('a CommonJS program a debugged Next server starts keeps Node’s start order, because the baseline switch leaves the server’s NODE_OPTIONS', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-next-child-'))
  context.after(() => removeTestFolder(folder))
  const helperPath = join(folder, 'helper.cjs')
  await writeFile(
    helperPath,
    [
      'let ready = false',
      'process.nextTick(() => { ready = true })',
      "Promise.resolve().then(() => console.log('PROMISE SEES READY ' + ready))",
    ].join('\n'),
  )
  const serverPath = join(folder, 'server.cjs')
  await writeFile(
    serverPath,
    [
      "const { execFileSync } = require('node:child_process')",
      "console.log('SERVER NODE_OPTIONS ' + process.env.NODE_OPTIONS)",
      // As a route that runs a helper does: the helper inherits the server's environment. Its own inspector's lines go to its stderr, which is left out.
      `const said = execFileSync(process.execPath, [${JSON.stringify(helperPath)}], { stdio: ['ignore', 'pipe', 'ignore'], timeout: ${RUN_LIMIT_MS} })`,
      "process.stdout.write('HELPER SAID ' + said)",
    ].join('\n'),
  )
  // Act
  const withoutCodebook = await nodeRunOf(
    [],
    serverPath,
    NEXT_SERVER_OWN_OPTIONS,
  )
  const withTheSwitch = await nodeRunOf(
    [],
    serverPath,
    `--import=${BASELINE_TIER_OFF_IMPORT_URL} ${NEXT_SERVER_OWN_OPTIONS}`,
  )
  // Assert
  assert.deepEqual(
    [withoutCodebook.code, withoutCodebook.stdout],
    [
      0,
      'SERVER NODE_OPTIONS --max-old-space-size=4096 --enable-source-maps --inspect=127.0.0.1:0\nHELPER SAID PROMISE SEES READY true\n',
    ],
  )
  assert.deepEqual(
    [withTheSwitch.code, withTheSwitch.stdout],
    [
      0,
      'SERVER NODE_OPTIONS --max-old-space-size=4096 --enable-source-maps --inspect=127.0.0.1:0\nHELPER SAID PROMISE SEES READY true\n',
    ],
  )
})

/** The compiled files the node launch's baseline switch loads from `dist/runtimeSupport/`: the switch and the two modules it requires. */
const SWITCH_MODULE_FILES = [
  'baselineTierOff.js',
  'constants.js',
  'forgetOwnPreloadEntries.js',
] as const

// Value: protects=a learner's code that starts a child Node with NODE_OPTIONS built from its own process.execArgv (minus the inspector option) keeps running under the node launch's baseline switch when the extension's folder path holds a space, and no require.cache key or resolved path of Module._pathCache names the extension's folder, so the switch's absolute path cannot reach the output journal or a saved replay through them; fails_when=the switch leaves its --require pair in process.execArgv (the child splits the path at the space and stops with MODULE_NOT_FOUND, the ship review's pass 2 finding), its modules in require.cache (the pass 2 finding on the module cache) or their resolutions in Module._pathCache (pass 3); no_claim=an inspector option the learner forwards, or the launch's other preloads (the request-context preload is a file URL, which holds no space); real Node runs here with the compiled switch copied into such a folder
test('the node launch’s baseline switch leaves no trace in the entry’s execArgv or module cache, so a child started from execArgv runs when the extension’s path holds a space', async (context) => {
  // Arrange
  // Node names every module in require.cache by its real path (macOS's temporary folder lies behind /var -> /private/var).
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-switch-trace-')),
  )
  context.after(() => removeTestFolder(folder))
  const switchFolder = join(folder, 'extension folder with space')
  await mkdir(switchFolder)
  for (const file of SWITCH_MODULE_FILES)
    await copyFile(
      join(__dirname, '..', 'runtimeSupport', file),
      join(switchFolder, file),
    )
  const entryPath = join(folder, 'trace-entry.cjs')
  await writeFile(
    entryPath,
    [
      "const { execFileSync } = require('node:child_process')",
      "console.log('EXEC_ARGV ' + JSON.stringify(process.execArgv))",
      `console.log('SWITCH_MODULES ' + JSON.stringify(Object.keys(require.cache).filter((key) => key.startsWith(${JSON.stringify(switchFolder + sep)}))))`,
      // Node's resolved-path cache maps each request the switch made to the file it found.
      `console.log('SWITCH_RESOLUTIONS ' + JSON.stringify(Object.values(require('node:module')._pathCache).filter((file) => file.startsWith(${JSON.stringify(switchFolder + sep)}))))`,
      // As code that hands its own Node options on to a child does, without the inspector's.
      "const childOptions = process.execArgv.filter((option) => !option.startsWith('--inspect')).join(' ')",
      'try {',
      "  const said = execFileSync(process.execPath, ['-e', \"console.log('CHILD RAN')\"], { env: { ...process.env, NODE_OPTIONS: childOptions }, stdio: 'pipe' })",
      "  process.stdout.write('CHILD SAID ' + said)",
      '} catch (error) {',
      "  console.log('CHILD FAILED ' + error.status + ' ' + String(error.stderr).split('\\n').find((line) => line.startsWith('Error:')))",
      '}',
    ].join('\n'),
  )
  // The node launch's switch options ({@link nodeLaunchSwitchOptions}), with the switch's copy in the folder whose path holds a space.
  const switchOptions = ['--require', join(switchFolder, 'baselineTierOff.js')]
  // Act
  const run = await nodeRunOf(switchOptions, entryPath)
  // Assert
  assert.deepEqual(run, {
    code: 0,
    stdout:
      'EXEC_ARGV []\nSWITCH_MODULES []\nSWITCH_RESOLUTIONS []\nCHILD SAID CHILD RAN\n',
    stderr: '',
  })
})
