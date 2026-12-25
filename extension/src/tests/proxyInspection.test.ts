import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import type { inspectConfiguredValues } from '../utils/inspectConfiguredValues'

/** The compiled module under test, which the child process loads. */
const INSPECTION_MODULE = join(
  __dirname,
  '..',
  'utils',
  'inspectConfiguredValues.js',
)

/** How long one paused program may take before the test fails instead of hanging. */
const PROGRAM_LIMIT_MS = 20_000

/**
 * Reads inspections in a real V8 that stands at a program's `debugger` statement, under V8's own side-effect check, as a stop of a run does.
 * The child process runs the program on its main thread; a worker of it holds the inspector session, so the reads go on while the main thread is paused.
 * @param program - The program's text, with one `debugger` statement.
 * @param inspections - The inspections, all required.
 * @returns What {@link inspectConfiguredValues} answered.
 * @example await inspectPausedProgram('const total = 3; debugger', [{ mode: 'value', path: 'total' }]) // => { values: { 'value:total': 3 }, unavailableValues: [] }
 */
async function inspectPausedProgram(
  program: string,
  inspections: readonly { mode: 'value' | 'type'; path: string }[],
): Promise<Awaited<ReturnType<typeof inspectConfiguredValues>>> {
  const worker = `
    const { parentPort, workerData } = require('node:worker_threads')
    const { writeSync } = require('node:fs')
    const { Session } = require('node:inspector/promises')
    const { inspectConfiguredValues } = require(workerData.module)
    // A pending inspector answer alone does not keep a worker running.
    parentPort.on('message', () => {})
    const session = new Session()
    session.connectToMainThread()
    session.on('Debugger.paused', async ({ params }) => {
      try {
        const facts = await inspectConfiguredValues(
          (parameters) => session.post('Debugger.evaluateOnCallFrame', parameters),
          params.callFrames[0].callFrameId,
          workerData.inspections,
          () => {},
        )
        writeSync(1, JSON.stringify(facts))
      } catch (error) {
        writeSync(2, String(error))
      } finally {
        await session.post('Debugger.resume')
      }
    })
    session.post('Debugger.enable').then(() => parentPort.postMessage('ready'))`
  const child = `
    const { Worker } = require('node:worker_threads')
    const worker = new Worker(${JSON.stringify(worker)}, {
      eval: true,
      workerData: ${JSON.stringify({ module: INSPECTION_MODULE, inspections: inspections.map((inspection) => ({ ...inspection, required: true })) })},
    })
    worker.once('message', () => {
      ;(function program() { ${program} })()
      setTimeout(() => worker.terminate(), 50)
    })`
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ['-e', child],
    { timeout: PROGRAM_LIMIT_MS },
  )
  assert.notEqual(stdout, '', `The paused program was not read: ${stderr}`)
  return JSON.parse(stdout)
}

// Value: protects=a chat that requires a value of an Immer draft (Redux Toolkit), a Vue or a MobX array reading the value the proxy itself reports, marked as such, instead of losing it to the proxy's get trap; fails_when=a refused read is not asked for the property itself, the array behind the draft (one entry) is read instead of the draft's answer (4), or the value is not marked; no_claim=the libraries themselves: the traps are written as Immer 10, Vue 3 and MobX 6 write them (measured on the real packages in Cycle 0204)
test('a value of a proxy that reports its own properties is read without its get trap and marked as reported by the proxy', async () => {
  // Arrange: the get trap of each proxy records the read, which V8 refuses as a side effect.
  const program = `
    const recorded = {}
    const record = (key) => { recorded[key] = true }
    const state = [{ base: [1, 2, 3, 4] }]
    const draft = new Proxy(state, {
      get(target, key) { record(key); return target[0].base[key] },
      getOwnPropertyDescriptor(target, key) {
        const own = Reflect.getOwnPropertyDescriptor(target[0].base, key)
        return own && { writable: true, configurable: key !== 'length', enumerable: own.enumerable, value: target[0].base[key] }
      },
    })
    const cart = new Proxy({ total: 12, items: [7, 8], owner: { name: 'Mia' } }, { get(target, key) { record(key); return target[key] } })
    debugger`

  // Act
  const facts = await inspectPausedProgram(program, [
    { mode: 'value', path: 'draft.length' },
    { mode: 'value', path: 'cart.total' },
    { mode: 'value', path: 'cart.items.length' },
    { mode: 'type', path: 'cart.owner.name' },
  ])

  // Assert
  assert.deepEqual(facts, {
    values: {
      'value:draft.length': 4,
      'value:cart.total': 12,
      'value:cart.items.length': 2,
      'type:cart.owner.name': 'string',
    },
    unavailableValues: [],
    reportedByProxy: [0, 1, 2, 3],
  })
})

// Value: protects=the learner from a value the program would not read: a store whose own answer runs its code (Solid) and keeps an empty array behind its proxy, a placeholder function behind an RPC client, a getter, and an object a proxy would unwrap; fails_when=the object behind a proxy is read (length 0 of a store of two), a function's own length or name is taken for the client's member, a getter runs, or an object's marker stands for what the proxy hands out; no_claim=which libraries keep such an object
test('a value only the app’s own code can answer stays unavailable, whatever the object behind its proxy holds', async () => {
  // Arrange
  const program = `
    const recorded = {}
    const record = (key) => { recorded[key] = true }
    const todos = new Proxy([], {
      get(target, key) { record(key); return ['a', 'b'][key] },
      getOwnPropertyDescriptor(target, key) {
        const own = Reflect.getOwnPropertyDescriptor(['a', 'b'], key)
        delete own.writable
        record(key)
        return Reflect.getOwnPropertyDescriptor(target, key)
      },
    })
    const client = new Proxy(function placeholder() {}, { get(target, key) { record(key); return 'users.list' } })
    const answer = new (class { #status = 200; get status() { record('status'); return this.#status } })()
    const state = new Proxy({ count: { inner: 4 } }, { get(target, key) { record(key); return target[key].inner } })
    debugger`

  // Act
  const facts = await inspectPausedProgram(program, [
    { mode: 'value', path: 'todos.length' },
    { mode: 'value', path: 'client.name' },
    { mode: 'value', path: 'answer.status' },
    { mode: 'value', path: 'state.count' },
  ])

  // Assert
  assert.deepEqual(facts.values, {})
  assert.deepEqual(
    facts.unavailableValues.map(({ path }) => path),
    [
      'value:todos.length',
      'value:client.name',
      'value:answer.status',
      'value:state.count',
    ],
  )
  assert.equal(facts.reportedByProxy, undefined)
})

// Value: protects=every stop that reads plain values: nothing is marked as a proxy's report when the plain read answered; fails_when=the second read replaces or marks a value the first one gave
test('a plain value beside a proxy is read as before and not marked', async () => {
  // Arrange
  const program = `
    const amount = { due: 120 }
    debugger`

  // Act
  const facts = await inspectPausedProgram(program, [
    { mode: 'value', path: 'amount.due' },
  ])

  // Assert
  assert.deepEqual(facts, {
    values: { 'value:amount.due': 120 },
    unavailableValues: [],
  })
})
