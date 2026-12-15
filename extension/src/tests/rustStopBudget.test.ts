import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type * as DebuggerModule from '../vscodeRustLldbDebugger'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor } from './utils/fakeLldbDap'
import { loadModule } from './utils/loadModule'

/** What a stop of the debugger reads when `lldb-dap`'s group, process group 4100 (the fake's first adapter), may still run. */
const LLDB_DAP_MAY_STILL_RUN = {
  cleanupConfirmed: false,
  remainingProcesses: ['lldb-dap (process group 4100) may still be running'],
}

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/**
 * Blocks the event loop synchronously for `durationMs` on the monotonic clock, simulating an extension-host stall before queued timers can resume.
 * Called by stop-budget tests that deliver disposal after a positive stop budget expires and before its graceful wait finishes.
 * @param durationMs - Milliseconds to stall on `performance.now()`.
 * @example spinPast(45) // advances performance.now() past a 30 ms stop budget
 */
function spinPast(durationMs: number): void {
  const until = performance.now() + durationMs
  while (performance.now() < until) {
    // Synchronous stall so no queued timer resumes the graceful wait before the deadline passes.
  }
}

/**
 * The real adapter host and debugger over a fake editor whose `lldb-dap` ignores `disconnect` (it stays alive until a signal ends it; SIGTERM does), with the inline adapter the editor holds for the session, so a test can call its `dispose()` as VS Code does when the session ends.
 * @param options.dateGlobal - Optional `Date` constructor injected into the loaded debugger module to move the wall clock without touching `performance.now()`.
 * @returns The fake editor, the debugger, its launch input, and a reader of the editor's adapter.
 */
async function stopBudgetHarness(
  options: { dateGlobal?: Pick<DateConstructor, 'now'> } = {},
) {
  const fake = await fakeLldbEditor({ onDisconnect: () => undefined })
  const factory = fake.factory()
  assert.ok(factory, 'the host registered no adapter factory')
  const createDescriptor = factory.createDebugAdapterDescriptor.bind(factory)
  const editorAdapters: vscode.DebugAdapter[] = []
  // VS Code keeps the descriptor's implementation and disposes it when the session ends.
  factory.createDebugAdapterDescriptor = (session, executable) => {
    const descriptor = createDescriptor(session, executable) as unknown as {
      implementation: vscode.DebugAdapter
    }
    editorAdapters.push(descriptor.implementation)
    return descriptor
  }
  const debuggerModule = options.dateGlobal
    ? await loadModule<typeof DebuggerModule>(
        resolve(__dirname, '../vscodeRustLldbDebugger.js'),
        { vscode: fake.editor },
        { Date: options.dateGlobal },
      )
    : fake.debuggerModule
  const debug = new debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    { canonicalizePath: async (path) => path, launchTimeoutMs: 5_000 },
  )
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/types',
    environment: { PATH: '/usr/bin:/bin' },
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: '/repo/target/debug/deps/fallow_types-1a2b3c',
    testName: 'levenshtein::tests::closest_match_finds_typo',
    stops: [
      {
        index: 0,
        declaredPath: 'crates/types/src/levenshtein.rs',
        citedPath: 'crates/types/src/levenshtein.rs',
        realPath: '/repo/crates/types/src/levenshtein.rs',
        hash: 'a'.repeat(64),
        line: 18,
        column: 9,
        inspections: [],
      },
    ],
    initCommands: [],
    citedSources: [],
    onOutput: () => undefined,
    onDeclaredStop: () => undefined,
    onLearnerPause: () => undefined,
    onResumed: () => undefined,
    onEnded: () => undefined,
    onFailed: () => undefined,
  }
  return {
    ...fake,
    debug,
    input,
    /** The inline adapter the editor holds for the run's session. */
    editorAdapter(): vscode.DebugAdapter {
      const [adapter] = editorAdapters
      assert.ok(adapter, 'the editor started no session')
      return adapter
    },
  }
}

/** Launches the test (every stop binds, so it is released) and gives the run's fake `lldb-dap`. */
async function launched(
  harness: Awaited<ReturnType<typeof stopBudgetHarness>>,
) {
  await harness.debug.launch(harness.input, new AbortController().signal)
  const [dap] = harness.adapters
  assert.ok(dap, 'no lldb-dap was spawned')
  return dap
}

// protects=a late editor dispose() from a spent stop sends lldb-dap's group no signal even if it arrives inside a retry stop's fresh budget (the editor's dispose carries no stop identity, so the earliest deadline stays latched), while the retry's own terminateOwnedTree ends the group and confirms cleanup with target-exit evidence (ship review pass 1, finding on lldbDebugAdapter.ts line 641; Codex sketch P1); fails_when=dispose() signals after a spent stop or a retry resets the disposal hold; no_claim=when VS Code calls dispose() (after the disconnect answer or its own disconnect timeout)
test("the editor's late disposal during a retry stop's graceful wait sends lldb-dap no signal, and the retry ends it", async () => {
  // Arrange
  const harness = await stopBudgetHarness()
  const dap = await launched(harness)
  // The test exited and said so; lldb-dap itself stays, as it ignores the disconnect.
  dap.event('exited', { exitCode: 0 })
  let releaseRetryGracefulWait = (): void => undefined
  const retryGracefulWait = new Promise<void>((resolveWait) => {
    releaseRetryGracefulWait = resolveWait
  })
  const originalStopDebugging = harness.editor.debug.stopDebugging.bind(
    harness.editor.debug,
  )
  harness.editor.debug.stopDebugging = async (session): Promise<void> => {
    const stopping = originalStopDebugging(session)
    if (harness.stopDebuggingCalls.length === 2) {
      await Promise.race([stopping, retryGracefulWait])
      return
    }
    await stopping
  }
  const spentStop = await harness.debug.stop(0)

  // Act
  const retrying = harness.debug.stop(2_000)
  await waitUntil(
    () => harness.stopDebuggingCalls.length === 2,
    'the retry stop asked the editor to end the session',
    2_000,
  )
  // The spent stop's late editor disposal arrives while the retry is still in its graceful wait.
  harness.editorAdapter().dispose()
  const signalsBeforeGracefulRelease = [...dap.signals]
  releaseRetryGracefulWait()
  const nextStop = await retrying

  // Assert
  assert.deepEqual(plain(spentStop), LLDB_DAP_MAY_STILL_RUN)
  assert.deepEqual(signalsBeforeGracefulRelease, [])
  assert.deepEqual(plain(nextStop), {
    cleanupConfirmed: true,
    remainingProcesses: [],
  })
  assert.deepEqual(dap.signals, ['SIGTERM'])
})

// protects=a stop with a positive budget records its deadline before its graceful wait and shares that deadline with a joined longer-budget caller: if the event loop stalls past the first stop's deadline, neither an editor dispose() delivered before the wait resumes nor terminateOwnedTree signals lldb-dap (ship review pass 1, finding on lldbDebugAdapter.ts line 641; Codex sketch P2); fails_when=the hold is latched only inside terminateOwnedTree or a joined caller extends the stop's deadline; no_claim=real OS scheduling latency
test('a stall past a positive stop budget with a longer-budget caller joined sends no signal at disposal or after the wait', async () => {
  // Arrange
  const harness = await stopBudgetHarness()
  const dap = await launched(harness)

  // Act
  const firstStop = harness.debug.stop(30)
  const joinedStop = harness.debug.stop(5_000)
  const stopDebuggingCount = harness.stopDebuggingCalls.length
  spinPast(45)
  // Disposal arrives after the first stop's deadline and before its graceful wait timer resumes.
  harness.editorAdapter().dispose()
  const signalsAtDisposal = [...dap.signals]
  const [firstResult, joinedResult] = await Promise.all([firstStop, joinedStop])

  // Assert
  assert.equal(stopDebuggingCount, 1)
  assert.deepEqual(signalsAtDisposal, [])
  assert.deepEqual(dap.signals, [])
  assert.deepEqual(plain(firstResult), LLDB_DAP_MAY_STILL_RUN)
  assert.deepEqual(plain(joinedResult), LLDB_DAP_MAY_STILL_RUN)
})

// protects=the stop's graceful wait, explicit terminateOwnedTree signal budget and editor disposal hold all read one monotonic deadline (performance.now()), so a wall clock jumping backward during the wait never grants extra budget to signal lldb-dap (Codex sketch P1); fails_when=performStop or endSessionGracefully reads Date.now() for the deadline or remaining budget; no_claim=Windows taskkill already spawned before the deadline
test('a wall clock that jumps backward during a stop grants no extra budget to signal lldb-dap', async () => {
  // Arrange
  let wallClockShiftMs = 0
  class ShiftingDate extends Date {
    static now(): number {
      return Date.now() - wallClockShiftMs
    }
  }
  const harness = await stopBudgetHarness({ dateGlobal: ShiftingDate })
  const dap = await launched(harness)

  // Act
  const stopping = harness.debug.stop(30)
  // Wall clock moves backward by 60 s while the stop is in its graceful wait.
  wallClockShiftMs = 60_000
  spinPast(45)
  harness.editorAdapter().dispose()
  const signalsAtDisposal = [...dap.signals]
  const stop = await stopping

  // Assert
  assert.deepEqual(signalsAtDisposal, [])
  assert.deepEqual(dap.signals, [])
  assert.deepEqual(plain(stop), LLDB_DAP_MAY_STILL_RUN)
})

// protects=the editor's dispose() of a session no Codebook stop ended (the learner's Stop button, lldb-dap's own end) still sends lldb-dap's group SIGTERM, as before the stop budget reached disposal; fails_when=the debugger reads a budget as spent before any stop started; no_claim=whether lldb-dap ends at that SIGTERM
test("the editor's disposal of a session no stop ended still sends lldb-dap SIGTERM", async () => {
  // Arrange
  const harness = await stopBudgetHarness()
  const dap = await launched(harness)

  // Act
  harness.editorAdapter().dispose()

  // Assert
  assert.deepEqual(dap.signals, ['SIGTERM'])
})

// protects=the editor's dispose() that arrives while a stop still has budget left sends lldb-dap's group SIGTERM, as before: only a spent budget holds the signal back; fails_when=the hold starts with the stop instead of with the end of its budget; no_claim=how long the editor takes to dispose
test("the editor's disposal inside a stop's budget still sends lldb-dap SIGTERM", async () => {
  // Arrange
  const harness = await stopBudgetHarness()
  const dap = await launched(harness)
  const stopping = harness.debug.stop(400)
  await waitUntil(
    () => harness.stopDebuggingCalls.length === 1,
    'the stop asked the editor to end the session',
    2_000,
  )

  // Act
  harness.editorAdapter().dispose()
  const signalsAtDisposal = [...dap.signals]
  const stop = await stopping

  // Assert
  assert.deepEqual(signalsAtDisposal, ['SIGTERM'])
  assert.deepEqual(plain(stop.remainingProcesses), [])
})

// protects=deactivation still ends an lldb-dap that outlived a stop whose budget is spent and the editor's disposal after it (SIGTERM to its own group), so nothing Codebook spawned is left by the stop's hold; fails_when=deactivation goes through the editor's disposal and honours the spent budget; no_claim=a hard extension-host exit, where no deactivation runs
test('deactivation ends lldb-dap after a stop whose budget is spent', async () => {
  // Arrange
  const harness = await stopBudgetHarness()
  const dap = await launched(harness)
  const spentStop = await harness.debug.stop(0)
  harness.editorAdapter().dispose()
  const signalsAfterEditorDisposal = [...dap.signals]

  // Act
  harness.host.dispose()

  // Assert
  assert.deepEqual(plain(spentStop), LLDB_DAP_MAY_STILL_RUN)
  assert.deepEqual(signalsAfterEditorDisposal, [])
  assert.deepEqual(dap.signals, ['SIGTERM'])
})

// protects=Codex Pass 2 #2: terminateOwnedTree anchors its monotonic deadline before probing isTreeGone() and honours the caller's absolute performance.now() deadline, so a slow tree probe that consumes the remaining budget never grants a second deadline or signals lldb-dap; fails_when=terminateOwnedTree computes endAt after isTreeGone() or reconstructs a fresh duration after the probe; no_claim=OS signal delivery latency once signalTree is called
test('a slow tree probe that spends the remaining stop budget never grants a second deadline or signals lldb-dap', async () => {
  // Arrange
  const harness = await stopBudgetHarness()
  const dap = await launched(harness)
  let slowed = false
  const originalIsTreeGone = dap.isTreeGone.bind(dap)
  dap.isTreeGone = () => {
    if (!slowed) {
      slowed = true
      spinPast(50)
    }
    return originalIsTreeGone()
  }

  // Act
  const stop = await harness.debug.stop(30)

  // Assert
  assert.equal(slowed, true)
  assert.deepEqual(dap.signals, [])
  assert.deepEqual(plain(stop), LLDB_DAP_MAY_STILL_RUN)
})

// protects=Codex Pass 2 fix check P3: performStop forwards its absolute monotonic endAt deadline through ClaimedLldbLaunch into terminateOwnedTree, so a scheduling delay between computing remaining deadlineMs and entering the adapter never reconstructs a second budget or signals lldb-dap; fails_when=performStop omits endAt or ClaimedLldbLaunch drops deadlineAtMs, causing terminateOwnedTree to compute a fresh deadline after the delay and send SIGTERM; no_claim=OS signal delivery latency once signalTree is called
test('a delay before entering terminateOwnedTree honours the caller absolute deadline and sends no signal', async () => {
  // Arrange
  const harness = await stopBudgetHarness()
  const originalRegisterLaunch = harness.host.registerLaunch.bind(harness.host)
  let delayedEntry = false
  harness.host.registerLaunch = (expected) => {
    const registration = originalRegisterLaunch(expected)
    return {
      ...registration,
      getClaimed: () => {
        const claimed = registration.getClaimed()
        if (!claimed) return undefined
        return {
          ...claimed,
          terminateOwnedTree: async (deadlineMs, deadlineAtMs) => {
            if (!delayedEntry) {
              delayedEntry = true
              spinPast(50)
            }
            return claimed.terminateOwnedTree(deadlineMs, deadlineAtMs)
          },
        }
      },
    }
  }
  const dap = await launched(harness)

  // Act
  const stop = await harness.debug.stop(30)

  // Assert
  assert.equal(delayedEntry, true)
  assert.deepEqual(dap.signals, [])
  assert.deepEqual(plain(stop), LLDB_DAP_MAY_STILL_RUN)
})
