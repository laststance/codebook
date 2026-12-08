import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  BASELINE_TIER_OFF_IMPORT_URL,
  V8_BASELINE_TIER_OFF_FLAG,
} from '../constants'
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
 * @param nodeOptions - The options a launch adds before the script (`--import <url>` or the flag itself; none for the control).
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
): Promise<HotCallbackRun> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-hot-callback-'))
  context.after(() => removeTestFolder(folder))
  const scriptPath = join(folder, 'hot-callback.cjs')
  await writeFile(scriptPath, hotCallbackScript(heat))
  const child = spawn(
    process.execPath,
    [...nodeOptions, '--expose-gc', '--inspect-brk=127.0.0.1:0', scriptPath],
    { stdio: ['ignore', 'pipe', 'pipe'] },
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

/**
 * Runs a script in a real Node with the given options and reports what its worker thread said: the script starts a worker with its own `process.execArgv`, as code that carries a loader into a worker does.
 * @param nodeOptions - The options a launch adds before the script.
 * @returns The script's whole output: `WORKER STARTED` when the worker ran, `WORKER REFUSED <code>` when Node refused its options, and `EXEC_ARGV <json>` for the parent's options.
 * @example await workerOutputWith(['--import', BASELINE_TIER_OFF_IMPORT_URL]) // => 'EXEC_ARGV [...]\nWORKER STARTED\n'
 */
function workerOutputWith(nodeOptions: readonly string[]): Promise<string> {
  const script = [
    "const { Worker } = require('node:worker_threads')",
    "console.log('EXEC_ARGV ' + JSON.stringify(process.execArgv))",
    'try {',
    "  const worker = new Worker('', { eval: true, execArgv: process.execArgv })",
    "  worker.once('exit', () => console.log('WORKER STARTED'))",
    '} catch (error) {',
    "  console.log('WORKER REFUSED ' + error.code)",
    '}',
  ].join('\n')
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeOptions, '-e', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    const limit = setTimeout(() => {
      child.kill('SIGKILL')
      reject(
        new Error(
          `The worker script did not end within ${RUN_LIMIT_MS} ms: ${output}`,
        ),
      )
    }, RUN_LIMIT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.once('error', reject)
    child.once('close', () => {
      clearTimeout(limit)
      resolve(output)
    })
  })
}

// Value: protects=code that starts a worker thread with its own process.execArgv keeps running under Codebook, because the baseline switch is an import and puts no V8 option into process.execArgv; fails_when=the switch is passed as the V8 flag on the command line (Node then refuses the worker with ERR_WORKER_INVALID_EXEC_ARGV, the review round's finding on the first form of this fix); no_claim=workers that set their own V8 options; real Node runs here
test('a worker thread started with the parent’s execArgv still starts when Node runs with the baseline switch', async () => {
  // Arrange
  const withTheSwitch = ['--import', BASELINE_TIER_OFF_IMPORT_URL]
  const withTheFlagItself = [V8_BASELINE_TIER_OFF_FLAG]
  // Act
  const switchOutput = await workerOutputWith(withTheSwitch)
  const flagOutput = await workerOutputWith(withTheFlagItself)
  // Assert
  // `-e` puts the script itself into process.execArgv after the options.
  const switchExecArgv: unknown[] = JSON.parse(
    /^EXEC_ARGV (.*)$/m.exec(switchOutput)?.[1] ?? '[]',
  )
  assert.match(switchOutput, /^WORKER STARTED$/m)
  assert.deepEqual(switchExecArgv.slice(0, 2), [
    '--import',
    BASELINE_TIER_OFF_IMPORT_URL,
  ])
  assert.equal(switchExecArgv.includes(V8_BASELINE_TIER_OFF_FLAG), false)
  assert.match(flagOutput, /^WORKER REFUSED ERR_WORKER_INVALID_EXEC_ARGV$/m)
})
