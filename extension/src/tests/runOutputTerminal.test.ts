import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import { StudyError } from '../errors'
import type { NodeServerHistorySink } from '../nodeServerHistorySink'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  NodeTestOutputTerminal,
  OutputTerminalFocusLostError,
  RunOutputTerminal,
  type OutputTerminalEditor,
  type OutputTerminalPlacement,
} from '../nodeTestOutputTerminal'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { nodeServerEventDetail } from '../utils/nodeServerEventDetail'
import {
  ProcessOutputTerminalSlot,
  openBestEffortOutputTerminal,
  openNodeProcessOutputTerminal,
  openNodeTestOutputTerminal,
  type OutputTerminalCloseBound,
} from '../utils/openRunOutputTerminal'
import type { NodeTestExecutionPlan } from '../utils/planNodeTestExecution'

import { createManualClock } from './utils/createManualClock'
import { defer } from './utils/defer'
import { loadModule } from './utils/loadModule'
import { createScriptHarness, settle } from './utils/nodeScriptRunHarness'
import { createHarness, until } from './utils/nodeServerRunHarness'
import { removeTestFolder } from './utils/removeTestFolder'

function createFakeEditor(
  options: {
    autoOpen?: boolean
    order?: string[]
    throwOnShow?: boolean
  } = {},
) {
  const autoOpen = options.autoOpen ?? true
  let emittersDisposed = 0
  const created: {
    readonly name: string
    readonly location: unknown
    readonly isTransient: unknown
    readonly chunks: string[]
    showCalls: number
    disposed: boolean
    pty: vscode.Pseudoterminal
  }[] = []
  class FakeEmitter<T> {
    private readonly listeners = new Set<(value: T) => void>()
    event = (listener: (value: T) => void): vscode.Disposable => {
      this.listeners.add(listener)
      return {
        dispose: (): void => {
          this.listeners.delete(listener)
        },
      }
    }
    fire(value: T): void {
      for (const listener of this.listeners) listener(value)
    }
    dispose(): void {
      emittersDisposed++
      this.listeners.clear()
    }
  }
  const editor: OutputTerminalEditor = {
    EventEmitter: FakeEmitter,
    window: {
      createTerminal: ((
        terminalOptions: vscode.ExtensionTerminalOptions,
      ): vscode.Terminal => {
        options.order?.push('create')
        const chunks: string[] = []
        const sub = terminalOptions.pty.onDidWrite((data) => {
          chunks.push(data)
        })
        const entry = {
          name: terminalOptions.name,
          location: terminalOptions.location,
          isTransient: terminalOptions.isTransient,
          chunks,
          showCalls: 0,
          disposed: false,
          pty: terminalOptions.pty,
        }
        created.push(entry)
        if (autoOpen) {
          queueMicrotask(() => {
            if (!entry.disposed) {
              options.order?.push('ready')
              terminalOptions.pty.open(undefined)
            }
          })
        }
        return {
          name: terminalOptions.name,
          show(): void {
            entry.showCalls++
            if (options.throwOnShow) throw new Error('terminal show failed')
          },
          dispose(): void {
            entry.disposed = true
            sub.dispose()
            terminalOptions.pty.close()
          },
        } as unknown as vscode.Terminal
      }) as typeof vscode.window.createTerminal,
    },
  }
  return { editor, created, emittersDisposed: () => emittersDisposed }
}

// Value: protects=editor-area terminal creation with `TerminalEditorLocationOptions` and `isTransient: true`, non-strict benign user close (including duplicate pty.close suppression), constructor throw cleanup, and CRLF line conversion; fails_when=RunOutputTerminal omits `isTransient: true`, loses `location`, fires duplicate close callbacks, leaks emitter/terminal on constructor throw, throws on writes after benign close, or skips `\r\n` normalization; no_claim=real VS Code/Cursor terminal renderer rendering
test('RunOutputTerminal opens as a transient editor-area terminal, cleans up on constructor error, and ignores writes cleanly after benign user close', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  let closedEvents = 0
  const terminal = new RunOutputTerminal({
    name: 'Codebook · Server output 12345678',
    editor,
    location: { viewColumn: 1 as vscode.ViewColumn, preserveFocus: true },
    strictSequence: false,
    onUnexpectedClose: () => {
      closedEvents++
    },
  })

  // Act
  await terminal.ready(new AbortController().signal)
  terminal.writeText('line1\nline2\r\n')
  created[0]!.pty.close()
  // Duplicate pty.close() must not fire a second unexpected-close callback.
  created[0]!.pty.close()
  terminal.writeText('ignored-after-close\n')
  terminal.reveal()
  terminal.dispose()

  // Assert
  assert.equal(created.length, 1)
  assert.deepEqual(created[0]!.location, { viewColumn: 1, preserveFocus: true })
  assert.equal(created[0]!.isTransient, true)
  assert.deepEqual(created[0]!.chunks, ['line1\r\nline2\r\n'])
  assert.equal(closedEvents, 1)
  assert.equal(created[0]!.disposed, true)

  // Arrange: constructor failure during show() must dispose both terminal and EventEmitter without leaking
  const {
    editor: failEditor,
    created: failCreated,
    emittersDisposed,
  } = createFakeEditor({ throwOnShow: true })

  // Act / Assert
  assert.throws(
    () =>
      new RunOutputTerminal({
        name: 'Codebook · Server output failshow',
        editor: failEditor,
        location: { viewColumn: 1 as vscode.ViewColumn, preserveFocus: true },
        strictSequence: false,
      }),
    /terminal show failed/,
  )
  assert.equal(failCreated[0]!.disposed, true)
  assert.equal(emittersDisposed(), 1)
})

// Value: protects=strict two-phase open order (`preparePlace` -> `createTerminal` -> `ready` -> `finalizeAfterOpen`), orphan-group release on failure, and rethrowing on abort instead of swallowing cancellation in `openBestEffortOutputTerminal`; fails_when=terminal opens after locking, `create`/`ready` order is wrong, an abort returns `undefined` instead of rethrowing, or a reserved empty group leaks without `release()`; no_claim=real editor group locking
test('openBestEffortOutputTerminal runs reserve -> create -> ready -> finalize in order, releases reserved group on failure, and rethrows on abort', async () => {
  // Arrange: success order check recording every step including create and ready
  const order: string[] = []
  const { editor, created } = createFakeEditor({ order })
  let unavailableErrors = 0
  const placement: OutputTerminalPlacement = {
    viewColumn: 1,
    finalizeAfterOpen: async () => {
      order.push('finalize')
    },
    release: async () => {
      order.push('release')
    },
  }

  // Act
  const opened = await openBestEffortOutputTerminal({
    name: 'Codebook · Script output abcd1234',
    editor,
    preparePlace: async () => {
      order.push('reserve')
      return placement
    },
    onUnexpectedClose: () => undefined,
    onUnavailable: () => {
      unavailableErrors++
    },
  })
  assert.ok(opened)
  opened.writeText('hello\n')
  await opened.close()
  await opened.close()

  // Assert: exact 5-step order and idempotent close
  assert.deepEqual(order, ['reserve', 'create', 'ready', 'finalize', 'release'])
  assert.equal(unavailableErrors, 0)
  assert.deepEqual(created[0]!.chunks, ['hello\r\n'])
  assert.equal(created[0]!.disposed, true)

  // Arrange: finalize failure must dispose terminal, release reserved group, and return undefined
  const failureOrder: string[] = []
  const { editor: editor2, created: created2 } = createFakeEditor({
    order: failureOrder,
  })
  let caughtFailure: unknown
  const failed = await openBestEffortOutputTerminal({
    name: 'Codebook · Script output fail1234',
    editor: editor2,
    preparePlace: async () => {
      failureOrder.push('reserve')
      return {
        viewColumn: 1 as vscode.ViewColumn,
        finalizeAfterOpen: async () => {
          failureOrder.push('finalize-throw')
          throw new Error('window unfocused during lock')
        },
        release: async (): Promise<void> => {
          failureOrder.push('release')
        },
      }
    },
    onUnexpectedClose: () => undefined,
    onUnavailable: (error) => {
      caughtFailure = error
    },
  })

  // Assert
  assert.equal(failed, undefined)
  assert.match(String(caughtFailure), /window unfocused during lock/)
  assert.deepEqual(failureOrder, [
    'reserve',
    'create',
    'ready',
    'finalize-throw',
    'release',
  ])
  assert.equal(created2[0]!.disposed, true)

  // Arrange: abort during preparePlace must rethrow without journaling unavailable
  const abortController = new AbortController()
  const { editor: abortEditor } = createFakeEditor()
  let abortUnavailableCalls = 0
  let abortReleased = false

  // Act / Assert
  await assert.rejects(
    openBestEffortOutputTerminal({
      name: 'Codebook · Server output abort123',
      editor: abortEditor,
      signal: abortController.signal,
      preparePlace: async () => {
        abortController.abort(new Error('stopped mid-reserve'))
        return {
          viewColumn: 1 as vscode.ViewColumn,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            abortReleased = true
          },
        }
      },
      onUnexpectedClose: () => undefined,
      onUnavailable: () => {
        abortUnavailableCalls++
      },
    }),
    /stopped mid-reserve/,
  )
  assert.equal(abortUnavailableCalls, 0)
  assert.equal(abortReleased, true)
})

// Value: protects=cause sanitization in `openNodeProcessOutputTerminal` even when `privateRoots` is omitted, preserving `StudyError.causeDetail` while still redacting secrets; fails_when=omitting `privateRoots` logs raw unredacted errors or pre-stringifying drops `StudyError.causeDetail`; no_claim=full `sanitizeCause` pattern matrix
test('openNodeProcessOutputTerminal always sanitizes causes and preserves StudyError causeDetail', async () => {
  // Arrange
  const { editor } = createFakeEditor()
  const recorded: { type: string; detail?: unknown }[] = []

  // Act
  const result = await openNodeProcessOutputTerminal({
    kind: 'Server',
    runId: 'san12345-server',
    editor,
    preparePlace: async () => {
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'Could not prepare output column.',
        'lock failed with Authorization: Bearer demo-bearer-value',
      )
    },
    record: (type, detail) => recorded.push({ type, detail }),
  })

  // Assert
  assert.equal(result, undefined)
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0]!.type, 'node-server.output-surface-unavailable')
  const cause = String((recorded[0]!.detail as { cause?: unknown })?.cause)
  assert.equal(cause.includes('Could not prepare output column.'), true)
  assert.equal(cause.includes('lock failed'), true)
  assert.equal(cause.includes('demo-bearer-value'), false)
})

// Value: protects=a test whose output column the editor refuses: no terminal opens over the learner's source, and none in the bottom panel; `location` is omitted only when no presentation is injected, and a terminal is disposed when it never gets ready or its column cannot be completed; fails_when=a refusal opens the terminal in the source's column or in the panel, a failure after the reservation skips `release()`, or a rejected `ready()` leaks the terminal; no_claim=Vitest/Bun process execution, and when the waiting terminal opens (studyWorkspaceOutputUnfocused.test.ts)
test('a refused column opens no terminal over the source, and a terminal that fails to open or to be placed is closed with its column', async () => {
  // Arrange: reservation refusal with presentation injected
  const { editor, created } = createFakeEditor()
  const refusals: unknown[] = []
  const signal = new AbortController().signal

  // Act
  const waiting = await openNodeTestOutputTerminal({
    runId: '12345678-test',
    editor,
    signal,
    createTerminal: (location) =>
      new NodeTestOutputTerminal('12345678-test', editor, undefined, location),
    preparePlace: async () => {
      throw new Error(
        'Focus this Codebook window before preparing its output terminal group.',
      )
    },
    onPlacementFallback: (error) => {
      refusals.push(error)
    },
    onClosedByLearner: () => undefined,
  })
  waiting.terminal.write({
    sequence: 1,
    elapsedMs: 5,
    channel: 'stdout',
    text: 'RUN\n',
  })

  // Assert
  assert.equal(refusals.length, 1)
  assert.equal(waiting.terminalName, undefined)
  assert.equal(created.length, 0)
  // The order of what the test printed is checked as in a terminal.
  assert.throws(
    () =>
      waiting.terminal.write({
        sequence: 1,
        elapsedMs: 6,
        channel: 'stdout',
        text: 'again',
      }),
    /missing, repeated or out of order/,
  )
  waiting.terminal.dispose()
  await waiting.release()

  // Arrange: no presentation injected (plain-Node test path)
  const { editor: plainEditor, created: plainCreated } = createFakeEditor()
  const plain = await openNodeTestOutputTerminal({
    runId: '87654321-test',
    signal,
    createTerminal: (location) =>
      new NodeTestOutputTerminal(
        '87654321-test',
        plainEditor,
        undefined,
        location,
      ),
    onPlacementFallback: () => undefined,
    onClosedByLearner: () => undefined,
  })
  assert.equal(plainCreated[0]!.location, undefined)
  assert.equal(plainCreated[0]!.isTransient, undefined)
  plain.terminal.dispose()

  // Arrange: a terminal cancelled before it was ready must be disposed instead of leaking
  const readyAbort = new AbortController()
  const { editor: leakEditor, created: leakCreated } = createFakeEditor({
    autoOpen: false,
  })
  const pendingTerminal = openNodeTestOutputTerminal({
    signal: readyAbort.signal,
    createTerminal: (location) =>
      new NodeTestOutputTerminal(
        'leak1234-test',
        leakEditor,
        undefined,
        location,
      ),
    preparePlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async () => undefined,
    }),
    runId: '12345678-test',
    onClosedByLearner: () => undefined,
    onPlacementFallback: () => undefined,
  })
  await settle(2)
  readyAbort.abort(new Error('cancelled while waiting for terminal ready'))
  await assert.rejects(pendingTerminal, /cancelled/i)
  assert.equal(leakCreated.length, 1)
  assert.equal(leakCreated[0]!.disposed, true)

  // Arrange: post-reservation finalize failure releases reserved group
  const { editor: failEditor, created: failCreated } = createFakeEditor()
  let releasedOnFail = false
  await assert.rejects(
    openNodeTestOutputTerminal({
      signal,
      createTerminal: (location) =>
        new NodeTestOutputTerminal(
          'deadbeef-test',
          failEditor,
          undefined,
          location,
        ),
      preparePlace: async () => ({
        viewColumn: 1 as vscode.ViewColumn,
        finalizeAfterOpen: async () => {
          throw new Error('lock rejected')
        },
        release: async (): Promise<void> => {
          releasedOnFail = true
        },
      }),
      runId: '12345678-test',
      onClosedByLearner: () => undefined,
      onPlacementFallback: () => undefined,
    }),
    /lock rejected/,
  )
  assert.equal(releasedOnFail, true)
  assert.equal(failCreated[0]!.disposed, true)
})

// Value: protects=a learner who looked at another window while a test was starting: the terminal is ready, so the test starts and prints there; fails_when=the column's missing lock ends the start, the terminal is closed, or the reason goes unrecorded; why_new=Issue 436 (hosted review of PR 437): a start went on in that case before the column was reserved; seam=a placement that refuses as the reader does while another window has the focus; no_claim=the reader's own refusal, which studyWorkspaceOutputColumn.test.ts pins
test('a test starts with its ready output terminal when the window loses the focus before the column gets its lock', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  const fallbacks: unknown[] = []
  let releases = 0

  // Act
  const opened = await openNodeTestOutputTerminal({
    signal: new AbortController().signal,
    createTerminal: (location) =>
      new NodeTestOutputTerminal('43600001-test', editor, undefined, location),
    preparePlace: async () => ({
      viewColumn: 1,
      finalizeAfterOpen: async () => {
        throw new OutputTerminalFocusLostError()
      },
      release: async (): Promise<void> => {
        releases += 1
      },
    }),
    runId: '12345678-test',
    onClosedByLearner: () => undefined,
    onPlacementFallback: (error) => {
      fallbacks.push(error)
    },
  })
  opened.terminal.write({
    sequence: 1,
    elapsedMs: 5,
    channel: 'stdout',
    text: 'RUN  v5.1.1\n',
  })

  // Assert
  assert.equal(created.length, 1)
  assert.equal(created[0]!.disposed, false)
  assert.deepEqual(created[0]!.chunks, ['RUN  v5.1.1\r\n'])
  assert.deepEqual(
    fallbacks.map((error) => (error as Error).message),
    ['Focus this Codebook window before locking its output terminal group.'],
  )
  assert.equal(releases, 0)

  // Act: the run ends.
  opened.terminal.dispose()
  await opened.release()

  // Assert: the column goes back as after any other run.
  assert.equal(releases, 1)
})

// Value: protects=OwnedNodeServerRun writing only post-hold masked output (both split-chunk learner secret and split-chunk Set-Cookie value stay buffered during hold and arrive masked afterwards), benign manual terminal close journaling `node-server.output-surface-closed`, `stop()` awaiting an asynchronous `placement.release()`, and aborting during `openOutputTerminal` never spawning the server; fails_when=split-chunk secret or cookie leaks unmasked, held output appears before declared headers settle, `stop()` returns before async `release()` finishes, or an aborted `openOutputTerminal` spawns the server; no_claim=real HTTP server or native editor host
test('OwnedNodeServerRun streams only masked post-hold output (including split-chunk secrets and cookies), awaits async release on stop, and never spawns after abort', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  let releaseResolved = false
  let finishRelease!: () => void
  const releaseGate = new Promise<void>((resolve) => {
    finishRelease = (): void => {
      releaseResolved = true
      resolve()
    }
  })
  const harness = createHarness({
    runId: 'abcd1234-server-run',
    useRealOutputCapture: true,
    signIn: {
      path: '/login',
      fields: { email: 'learner@example.test' },
      secretField: 'credential',
      secret: 'ask-learner',
    },
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: (): Promise<void> => releaseGate,
    }),
    outputTerminalEditor: editor,
  })
  const phrase = 'maple-forest-river-stone'

  // Act: prepare, start sign-in, emit split-chunk secret + split-chunk cookie during hold
  await harness.run.prepare()
  await harness.emitOutput('Server listening on :4100\n')
  await harness.run.sendRequest('key-1', { secret: phrase })
  await harness.emitOutput('login echo maple-forest-')
  await harness.emitOutput('river-stone done\n')
  await harness.emitOutput('cookie echo session-cookie-alpha-')
  await harness.emitOutput('beta ok\n')
  // During hold, neither held line may reach the terminal yet.
  const textWhileHeld = created[0]!.chunks.join('')
  assert.equal(textWhileHeld.includes('login echo'), false)
  assert.equal(textWhileHeld.includes('cookie echo'), false)
  const [signInExchange] = harness.sender.exchanges
  signInExchange?.onSetCookie?.(['sid=session-cookie-alpha-beta; Path=/'])
  signInExchange?.response.resolve({
    status: 200,
    contentType: 'application/json',
    body: 'signed-in',
    bodyBytes: 9,
    readCut: false,
    elapsedMs: 1,
  })
  await settle()
  const declaredExchange = harness.sender.exchanges[1]
  declaredExchange?.response.resolve({
    status: 200,
    contentType: 'application/json',
    body: 'ok',
    bodyBytes: 2,
    readCut: false,
    elapsedMs: 1,
  })
  await until(harness, (view) => view.response !== undefined)
  // Emit enough post-release output to flush past the known-value holdback window before dismissing the terminal.
  await harness.emitOutput(
    'request completed 200 ok — flushing known-value holdback window\n',
  )
  // User dismisses the terminal tab before stop: benign close must journal and never fail stop.
  created[0]!.pty.close()
  await harness.emitOutput('after-manual-close\n')
  // stop() must wait for asynchronous placement.release() even though onStopped starts closeOutputTerminal() fire-and-forget.
  let stopSettled = false
  const stopping = harness.run.stop().then(() => {
    stopSettled = true
  })
  await settle(6)
  assert.equal(stopSettled, false)
  assert.equal(releaseResolved, false)
  finishRelease()
  await stopping
  assert.equal(stopSettled, true)
  assert.equal(releaseResolved, true)

  // Assert
  const terminalText = created[0]!.chunks.join('')
  assert.equal(created.length, 1)
  assert.equal(created[0]!.name, 'Codebook · Server output abcd1234')
  assert.deepEqual(created[0]!.location, { viewColumn: 1, preserveFocus: true })
  assert.equal(created[0]!.isTransient, true)
  assert.equal(terminalText.includes('Server listening on :4100\r\n'), true)
  assert.equal(terminalText.includes('login echo [masked] done\r\n'), true)
  assert.equal(terminalText.includes('cookie echo [masked] ok\r\n'), true)
  assert.equal(terminalText.includes('maple-forest-river-stone'), false)
  assert.equal(terminalText.includes('session-cookie-alpha-beta'), false)
  assert.equal(terminalText.includes('after-manual-close'), false)
  assert.equal(created[0]!.disposed, true)
  assert.equal(
    harness.events.some(
      (event) => event.type === 'node-server.output-surface-closed',
    ),
    true,
  )
  assert.equal(
    harness.events.some(
      (event) => event.type === 'node-server.output-surface-unavailable',
    ),
    false,
  )

  // Arrange: stopping while prepareOutputTerminalPlace is pending must abort prepare and never spawn the server
  const { editor: abortEditor } = createFakeEditor()
  let abortPlaceEntered!: () => void
  const abortPlaceReady = new Promise<void>((resolve) => {
    abortPlaceEntered = resolve
  })
  const abortHarness = createHarness({
    runId: 'stop0001-server-run',
    prepareOutputTerminalPlace: (signal) =>
      new Promise<OutputTerminalPlacement>((_resolve, reject) => {
        abortPlaceEntered()
        signal?.addEventListener(
          'abort',
          () => reject(signal.reason ?? new Error('aborted')),
          { once: true },
        )
      }),
    outputTerminalEditor: abortEditor,
  })
  const preparing = abortHarness.run.prepare()
  await abortPlaceReady
  await abortHarness.run.stop()
  await assert.rejects(preparing)
  assert.equal(abortHarness.calls.launch, 0)
  assert.equal(
    abortHarness.events.some(
      (event) => event.type === 'node-server.output-surface-unavailable',
    ),
    false,
  )
})

// Value: protects=OwnedNodeServerRun dropping held output on sign-in stop/abort without leaking it to the left-column terminal while still having streamed pre-hold output and journaling `node-server.output-withheld`; fails_when=output emitted during a sign-in hold that aborts before headers settle ever reaches the editor terminal or pre-hold output/withheld event are absent; no_claim=real HTTP transport
test('OwnedNodeServerRun never writes dropped held sign-in output to its left editor terminal when stopped mid-hold', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  const harness = createHarness({
    runId: 'drop1234-server-run',
    useRealOutputCapture: true,
    signIn: {
      path: '/login',
      fields: { email: 'learner@example.test' },
      secretField: 'credential',
      secret: 'ask-learner',
    },
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async () => undefined,
    }),
    outputTerminalEditor: editor,
  })

  const entry = 'entry-load'

  // Act: start sign-in, emit output while held before headers arrive, stop run immediately
  await harness.run.prepare()
  await harness.run.sendRequest('key-drop', {
    secret: entry,
  })
  await harness.emitOutput('rotated-cookie-during-hold-never-released\n')
  await harness.run.stop()

  // Assert
  const terminalText = created[0]!.chunks.join('')
  assert.equal(terminalText.includes('server log line\r\n'), true)
  assert.equal(
    terminalText.includes('rotated-cookie-during-hold-never-released'),
    false,
  )
  assert.equal(
    harness.events.some(
      (event) => event.type === 'node-server.output-withheld',
    ),
    true,
  )
  assert.equal(created[0]!.disposed, true)
})

// Value: protects=OwnedNodeScriptRun streaming output to its left editor terminal, treating benign user dismissal cleanly, awaiting async group release on stop, keeping `openOutputTerminal` inside `core.prepare()` so `stop()` waits for it without spawning, and executing cleanly when placement is unavailable; fails_when=script output never reaches the terminal, user dismissal fails the script, `stop()` races `openOutputTerminal`, or a reservation refusal aborts execution; no_claim=real Node script process execution
test('OwnedNodeScriptRun streams output into its left editor terminal, handles user dismissal and stop during open, and degrades cleanly when placement is unavailable', async () => {
  // Arrange: happy path with user dismissal mid-run and async release
  const { editor: okEditor, created: okCreated } = createFakeEditor()
  let okReleased = false
  const okHarness = createScriptHarness({
    runId: 'ab123456-script-run',
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async (): Promise<void> => {
        await settle(2)
        okReleased = true
      },
    }),
    outputTerminalEditor: okEditor,
  })

  // Act
  await okHarness.run.prepare()
  okHarness.emitOutput('step 1 done\n')
  okCreated[0]!.pty.close()
  okHarness.emitOutput('step 2 after dismissal\n')
  okHarness.exits({ exitCode: 0, signal: null })
  await settle(8)

  // Assert
  assert.equal(okCreated.length, 1)
  assert.equal(okCreated[0]!.name, 'Codebook · Script output ab123456')
  assert.deepEqual(okCreated[0]!.location, {
    viewColumn: 1,
    preserveFocus: true,
  })
  assert.equal(okCreated[0]!.isTransient, true)
  assert.deepEqual(okCreated[0]!.chunks, ['step 1 done\r\n'])
  assert.equal(okCreated[0]!.disposed, true)
  assert.equal(okReleased, true)
  assert.equal(
    okHarness.events.some(
      (event) => event.type === 'node-server.output-surface-closed',
    ),
    true,
  )
  assert.equal(okHarness.run.view().state, 'ended')

  // Arrange: placement refused -> must journal unavailable and still run to normal exit
  const { editor: failEditor } = createFakeEditor()
  const failHarness = createScriptHarness({
    runId: 'ef567890-script-run',
    prepareOutputTerminalPlace: async () => {
      throw new Error('Window unfocused')
    },
    outputTerminalEditor: failEditor,
  })

  // Act
  await failHarness.run.prepare()
  failHarness.emitOutput('ran without terminal\n')
  failHarness.exits({ exitCode: 0, signal: null })
  await settle(6)

  // Assert
  assert.equal(
    failHarness.events.some(
      (event) => event.type === 'node-server.output-surface-unavailable',
    ),
    true,
  )
  assert.equal(failHarness.run.view().state, 'ended')

  // Assert: stop() on script run awaits a gated async placement.release() before resolving
  const { editor: gatedEditor } = createFakeEditor()
  let releaseGate!: () => void
  let gatedReleased = false
  const gatedHarness = createScriptHarness({
    runId: 'gt123456-script-run',
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async (): Promise<void> => {
        await new Promise<void>((resolve) => {
          releaseGate = resolve
        })
        gatedReleased = true
      },
    }),
    outputTerminalEditor: gatedEditor,
  })
  await gatedHarness.run.prepare()
  let stopSettled = false
  const stopPromise = gatedHarness.run.stop().then(() => {
    stopSettled = true
  })
  await settle(6)
  assert.equal(stopSettled, false)
  assert.equal(gatedReleased, false)
  releaseGate()
  await stopPromise
  assert.equal(gatedReleased, true)
  assert.equal(stopSettled, true)

  // Assert: stop() while openOutputTerminal is pending inside core.prepare() must wait for unwind and never launch
  const { editor: stopEditor } = createFakeEditor()
  let scriptPlaceEntered!: () => void
  const scriptPlaceReady = new Promise<void>((resolve) => {
    scriptPlaceEntered = resolve
  })
  let scriptUnwound = false
  const stopHarness = createScriptHarness({
    runId: 'st123456-script-run',
    prepareOutputTerminalPlace: (signal) =>
      new Promise<OutputTerminalPlacement>((_resolve, reject) => {
        scriptPlaceEntered()
        signal?.addEventListener(
          'abort',
          () => {
            scriptUnwound = true
            reject(signal.reason ?? new Error('script stopped'))
          },
          { once: true },
        )
      }),
    outputTerminalEditor: stopEditor,
  })
  const scriptPreparing = stopHarness.run.prepare()
  await scriptPlaceReady
  await stopHarness.run.stop()
  await assert.rejects(scriptPreparing)
  assert.equal(scriptUnwound, true)
  assert.equal(stopHarness.launches.length, 0)
})

/** Makes a reserved place whose window keeps the output of finished runs, and counts what the window was given and what came back. */
function placeThatKeepsOutput() {
  const kept: (() => Promise<boolean>)[] = []
  let releases = 0
  return {
    kept,
    releases: (): number => releases,
    placement: async (): Promise<OutputTerminalPlacement> => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async (): Promise<void> => {
        releases += 1
      },
      keepAfterRun: (close) => {
        kept.push(close)
        return true
      },
    }),
  }
}

// protects=a script's output closes with its run, before the learner compared the chat's answer with it; or the learner's later close of the tab is written into the journal of a run that is over.
test('a script that ended leaves its output to the window, and Stop and the learner’s close of the tab change nothing about the run', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  const place = placeThatKeepsOutput()
  const harness = createScriptHarness({
    runId: 'ab123456-script-run',
    prepareOutputTerminalPlace: place.placement,
    outputTerminalEditor: editor,
  })
  await harness.run.prepare()
  harness.emitOutput('4 rows\n')

  // Act
  harness.exits({ exitCode: 0, signal: null })
  await settle(8)
  await harness.run.stop()
  const standsAfterStop = !created[0]!.disposed
  created[0]!.pty.close()
  await settle(4)

  // Assert
  assert.equal(standsAfterStop, true)
  assert.equal(place.kept.length, 1)
  assert.equal(place.releases(), 1)
  assert.equal(harness.run.view().state, 'ended')
  assert.equal(
    harness.events.some(
      (event) => event.type === 'node-server.output-surface-closed',
    ),
    false,
  )
})

// protects=the log of a server the chat stopped after its answer goes with the server.
test('a stopped server leaves its log to the window, which closes it and its column later', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  const place = placeThatKeepsOutput()
  const harness = createHarness({
    runId: 'ab123456-server-run',
    prepareOutputTerminalPlace: place.placement,
    outputTerminalEditor: editor,
  })
  await harness.run.prepare()

  // Act
  await harness.run.stop()
  const afterStop = {
    disposed: created[0]!.disposed,
    releases: place.releases(),
  }
  await place.kept[0]!()

  // Assert
  assert.match(created[0]!.chunks.join(''), /server log line/)
  assert.deepEqual(afterStop, { disposed: false, releases: 0 })
  assert.equal(created[0]!.disposed, true)
  assert.equal(place.releases(), 1)
})

// protects=the output of a Node test closes when the test is released.
test('a Node test’s output can be left to the window, and is no longer the test’s to lose', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  const window = placeThatKeepsOutput()
  let closesHeardByRun = 0
  const opened = await openNodeTestOutputTerminal({
    signal: new AbortController().signal,
    createTerminal: (location) =>
      new NodeTestOutputTerminal(
        '12345678-test',
        editor,
        () => {
          closesHeardByRun += 1
        },
        location,
      ),
    preparePlace: window.placement,
    runId: '12345678-test',
    onClosedByLearner: () => undefined,
    onPlacementFallback: () => undefined,
  })
  const isLeftWithoutOutput = opened.leaveToWindow()
  opened.terminal.write({
    sequence: 1,
    elapsedMs: 5,
    channel: 'stdout',
    text: '1 passed\n',
  })

  // Act
  const isLeft = opened.leaveToWindow()
  created[0]!.pty.close()
  await settle(2)

  // Assert
  assert.equal(isLeftWithoutOutput, false)
  assert.equal(isLeft, true)
  assert.equal(window.kept.length, 1)
  assert.equal(closesHeardByRun, 0)
  assert.equal(window.releases(), 1)
})

// Value: protects=ProcessOutputTerminalSlot awaiting in-flight open cleanup on close() and ignoring open() after close(), OwnedNodeServerRun checking assertPortFree AFTER openOutputTerminal so ports claimed during terminal setup abort before launch, and nodeServerEventDetail whitelisting bounded cause for node-server.output-surface-unavailable; fails_when=close() returns before in-flight open releases its group, server spawns onto a port occupied during terminal setup, or production journal drops output-surface-unavailable cause to { omitted: true }; why_new=Pass 1 review findings in openRunOutputTerminal.ts, ownedNodeServerRun.ts, and nodeServerEventDetail.ts; seam=none; no_claim=real OS port bind race after assertPortFree
test('ProcessOutputTerminalSlot awaits in-flight open on close, server runs assertPortFree after terminal open, and production journal preserves output-surface-unavailable cause', async () => {
  // Arrange: ProcessOutputTerminalSlot close() while open() is awaiting preparePlace
  const { editor: slotEditor } = createFakeEditor()
  let finishPlace!: (placement: OutputTerminalPlacement) => void
  let markPlaceEntered!: () => void
  const placeEntered = new Promise<void>((resolve) => {
    markPlaceEntered = resolve
  })
  let slotReleased = false
  const slot = new ProcessOutputTerminalSlot()
  const opening = slot.open({
    kind: 'Server',
    runId: 'sl123456-slot-run',
    editor: slotEditor,
    preparePlace: () =>
      new Promise<OutputTerminalPlacement>((resolve) => {
        markPlaceEntered()
        finishPlace = resolve
      }),
    record: () => undefined,
  })
  await placeEntered

  // Act: close() before open() resolves must stay pending until open() unwinds and releases the group
  let closeSettled = false
  const closing = slot.close().then(() => {
    closeSettled = true
  })
  await settle(4)
  assert.equal(closeSettled, false)
  finishPlace({
    viewColumn: 1,
    finalizeAfterOpen: async () => undefined,
    release: async () => {
      slotReleased = true
    },
  })
  await Promise.all([opening, closing])

  // Assert: close() waited for release, and calling close() synchronously right after open() skips preparePlace
  assert.equal(slotReleased, true)
  assert.equal(closeSettled, true)

  const syncClosedSlot = new ProcessOutputTerminalSlot()
  let syncClosePrepareCalled = false
  const syncOpening = syncClosedSlot.open({
    kind: 'Server',
    runId: 'sc123456-sync-close',
    editor: slotEditor,
    preparePlace: async () => {
      syncClosePrepareCalled = true
      throw new Error('should not reserve when closed before microtask runs')
    },
    record: () => undefined,
  })
  await Promise.all([syncOpening, syncClosedSlot.close()])
  assert.equal(syncClosePrepareCalled, false)

  // Arrange & Act: reentrant slot.close() invoked synchronously inside preparePlace must still await release()
  const reentrantSlot = new ProcessOutputTerminalSlot()
  let reentrantClosePromise: Promise<void> | undefined
  let reentrantCloseSettled = false
  let finishReentrantRelease!: () => void
  const reentrantOpening = reentrantSlot.open({
    kind: 'Server',
    runId: 're123456-reentrant',
    editor: slotEditor,
    preparePlace: async () => {
      reentrantClosePromise = reentrantSlot.close().then(() => {
        reentrantCloseSettled = true
      })
      return {
        viewColumn: 1 as vscode.ViewColumn,
        finalizeAfterOpen: async (): Promise<void> => undefined,
        release: (): Promise<void> =>
          new Promise<void>((resolve) => {
            finishReentrantRelease = resolve
          }),
      }
    },
    record: () => undefined,
  })
  await settle(6)
  assert.ok(reentrantClosePromise)
  assert.equal(reentrantCloseSettled, false)
  finishReentrantRelease()
  await Promise.all([reentrantOpening, reentrantClosePromise])
  assert.equal(reentrantCloseSettled, true)

  let calledAfterClose = false
  await slot.open({
    kind: 'Server',
    runId: 'sl999999-after-close',
    editor: slotEditor,
    preparePlace: async () => {
      calledAfterClose = true
      throw new Error('should not reserve after close')
    },
    record: () => undefined,
  })
  assert.equal(calledAfterClose, false)

  // Arrange: stop() arriving while assertPortFree is pending must abort before launchServer runs
  let releasePortCheck!: () => void
  const stopDuringPortHarness = createHarness({
    runId: 'sp123456-stop-port',
    assertPortFreeGate: new Promise<void>((resolve) => {
      releasePortCheck = resolve
    }),
  })
  const prepareDuringStop = stopDuringPortHarness.run
    .prepare()
    .catch((error: unknown) => error)
  await settle(4)
  const stopDone = stopDuringPortHarness.run.stop()
  releasePortCheck()
  await Promise.all([prepareDuringStop, stopDone])
  assert.equal(stopDuringPortHarness.calls.launch, 0)

  // Arrange: OwnedNodeServerRun checks the port only once the terminal's place is complete, and closes the terminal when the port is occupied
  let serverReleased = false
  let finishPlacing!: () => void
  const placing = new Promise<void>((resolve) => {
    finishPlacing = resolve
  })
  const { editor: serverEditor, created: serverCreated } = createFakeEditor()
  const serverHarness = createHarness({
    runId: 'po123456-port-order',
    prepareOutputTerminalPlace: async () => {
      serverHarness.order.push('openOutputTerminal')
      return {
        viewColumn: 1 as vscode.ViewColumn,
        finalizeAfterOpen: async (): Promise<void> => {
          await placing
          serverHarness.order.push('placeCompleted')
        },
        release: async (): Promise<void> => {
          serverReleased = true
        },
      }
    },
    outputTerminalEditor: serverEditor,
    portTaken: new StudyError('RUNTIME_FAILED', 'Port 4100 is already in use'),
  })

  // Act & Assert: the port is not checked while the place is incomplete; then prepare rejects on the port conflict without launching, and releases the opened terminal
  const preparingServer = serverHarness.run.prepare()
  void preparingServer.catch(() => undefined)
  await settle(6)
  assert.equal(serverHarness.order.at(-1), 'openOutputTerminal')
  finishPlacing()
  await assert.rejects(preparingServer, /Port 4100 is already in use/)
  assert.deepEqual(serverHarness.order, [
    'resolveStops',
    'assertSourcesUnchanged',
    'resolveLaunch',
    'openOutputTerminal',
    'placeCompleted',
    'assertPortFree',
    'debugger.release',
    'forgetProcess',
  ])
  assert.equal(serverHarness.calls.launch, 0)
  assert.equal(serverCreated[0]!.disposed, true)
  assert.equal(serverReleased, true)

  // Assert: production nodeServerEventDetail preserves bounded cause and empty closed detail
  assert.deepEqual(
    nodeServerEventDetail('node-server.output-surface-unavailable', {
      cause:
        'Focus this Codebook window before preparing its output terminal group.',
      secretExtra: 'dropped',
    }),
    {
      cause:
        'Focus this Codebook window before preparing its output terminal group.',
    },
  )
  assert.deepEqual(
    nodeServerEventDetail('node-server.output-surface-closed', {
      ignored: true,
    }),
    {},
  )
})

// Value: protects=bounding output-terminal close and placement.release() waits inside NODE_SERVER_STOP_DEADLINE_MS across OwnedNodeServerRun, OwnedNodeScriptRun, ProcessOutputTerminalSlot, and openNodeTestOutputTerminal (including stop during finalizeAfterOpen/prepare, repeat stop deduplication, retried stop budget after failed core.stop, non-blocking onStopped foreign listener report, native setTimeout fallback, NaN/0/Infinity bounds, and synchronous throw isolation); fails_when=stop() or prepare failure hangs past NODE_SERVER_STOP_DEADLINE_MS on a wedged placement.release(), stop during finalizeAfterOpen rejects with false RUNTIME_FAILED, repeat stop waits another 10 s, retried stop gets 0 ms budget, reportForeignListener blocks behind release(), or background release rejection escapes unhandled; why_new=Cycle 0174 Task 2 + OCR review hardening (Cycle 0173 PR #437 hosted CodeRabbit Major on openRunOutputTerminal.ts:87); seam=none; no_claim=real VS Code extension host layout queue
test('OwnedNodeServerRun, OwnedNodeScriptRun, ProcessOutputTerminalSlot, and openNodeTestOutputTerminal bound blocked placement.release() within NODE_SERVER_STOP_DEADLINE_MS while finishing cleanup in background', async (t) => {
  await t.test(
    'OwnedNodeServerRun.stop() returns on NODE_SERVER_STOP_DEADLINE_MS, deduplicates repeat stop(), keeps onStopped reportForeignListener unblocked, and isolates background release rejection',
    async () => {
      // Arrange: server with foreign occupant and a gated placement.release() that increments call count and settles only after unblock
      const { editor, created } = createFakeEditor()
      let releaseCalls = 0
      let releaseFinished = false
      let unblockRelease!: () => void
      const harness = createHarness({
        runId: 'bd123456-server-deadline',
        occupant: { pid: 9999, command: 'other-server' },
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            releaseCalls += 1
            await new Promise<void>((resolve) => {
              unblockRelease = resolve
            })
            releaseFinished = true
          },
        }),
        outputTerminalEditor: editor,
      })
      await harness.run.prepare()

      // Act: stop() must dispose terminal immediately, journal foreign listener without blocking behind release(), wait while budget remains, and return on NODE_SERVER_STOP_DEADLINE_MS
      let stopSettled = false
      const stopping = harness.run.stop().then(() => {
        stopSettled = true
      })
      await settle(6)
      assert.equal(created[0]!.disposed, true)
      assert.equal(releaseCalls, 1)
      assert.equal(stopSettled, false)
      assert.equal(
        harness.events.some(
          (event) => event.type === 'node-server.port-held-by-other',
        ),
        true,
      )

      harness.clock.advance(9_999)
      await settle(4)
      assert.equal(stopSettled, false)

      harness.clock.advance(1)
      await settle(6)

      // Assert: stop() resolved on deadline without error while release stays alive in background
      assert.equal(stopSettled, true)
      assert.equal(releaseFinished, false)
      assert.equal(harness.run.view().state, 'stopped')
      await stopping

      // Repeat stop() after deadline must resolve immediately without waiting another 10 s
      let repeatSettled = false
      const repeatStop = harness.run.stop().then(() => {
        repeatSettled = true
      })
      await settle(4)
      assert.equal(repeatSettled, true)
      await repeatStop

      // Unblocking background release completes after await gate inside release()
      unblockRelease()
      await settle(4)
      assert.equal(releaseFinished, true)
      assert.equal(releaseCalls, 1)

      // Background release rejection after deadline must not escape as unhandledRejection
      const { editor: rejectEditor } = createFakeEditor()
      let rejectRelease!: (error: Error) => void
      let rejectCaughtInside = false
      const rejectHarness = createHarness({
        runId: 'bd123457-server-reject',
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            await new Promise<void>((_resolve, reject) => {
              rejectRelease = reject
            })
          },
        }),
        outputTerminalEditor: rejectEditor,
      })
      await rejectHarness.run.prepare()
      const rejectStop = rejectHarness.run.stop()
      await settle(6)
      rejectHarness.clock.advance(10_000)
      await rejectStop
      rejectRelease(new Error('late layout failure'))
      await settle(4)
      rejectCaughtInside = true
      assert.equal(rejectCaughtInside, true)
    },
  )

  await t.test(
    'OwnedNodeScriptRun.stop() bounds blocked release() with partial budget, runs finalizeIfStopped, bounds prepare() failures, and gives retried stop() a fresh remaining budget',
    async () => {
      // Arrange: script run whose close spends 3,000 ms before blocked placement.release()
      const { editor, created } = createFakeEditor()
      let releaseCalls = 0
      let releaseFinished = false
      let unblockRelease!: () => void
      const harness = createScriptHarness({
        runId: 'bd654321-script-deadline',
        holdClose: true,
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            releaseCalls += 1
            await new Promise<void>((resolve) => {
              unblockRelease = resolve
            })
            releaseFinished = true
          },
        }),
        outputTerminalEditor: editor,
      })
      await harness.run.prepare()

      // Act: spend 3,000 ms in core.stop(), then unblock process close; remaining budget is 7,000 ms
      let stopSettled = false
      const stopping = harness.run.stop().then(() => {
        stopSettled = true
      })
      await settle(4)
      harness.clock.advance(3_000)
      harness.process.closeGate.resolve()
      await settle(6)
      assert.equal(created[0]!.disposed, true)
      assert.equal(releaseCalls, 1)
      assert.equal(stopSettled, false)

      harness.clock.advance(6_999)
      await settle(4)
      assert.equal(stopSettled, false)

      harness.clock.advance(1)
      await settle(6)

      // Assert: stop() resolved cleanly on deadline, finalizeIfStopped() ran, repeat stop() is immediate, and background release settles after unblock
      assert.equal(stopSettled, true)
      assert.equal(releaseFinished, false)
      await stopping
      assert.equal(harness.run.view().state, 'stopped')
      assert.equal(harness.run.view().end?.kind, 'stopped')
      let repeatScriptStopped = false
      const repeatStop = harness.run.stop().then(() => {
        repeatScriptStopped = true
      })
      await settle(4)
      assert.equal(repeatScriptStopped, true)
      await repeatStop
      unblockRelease()
      await settle(4)
      assert.equal(releaseFinished, true)
      assert.equal(releaseCalls, 1)

      // Arrange: non-stop script prepare() failure (armFails) with blocked placement.release() must reject at NODE_SERVER_STOP_DEADLINE_MS
      const { editor: failPrepEditor } = createFakeEditor()
      let unblockFailPrepRelease!: () => void
      let failPrepReleaseStarted!: () => void
      const failPrepReleaseEntered = new Promise<void>((resolve) => {
        failPrepReleaseStarted = resolve
      })
      let failPrepReleased = false
      const failPrepHarness = createScriptHarness({
        runId: 'bd654322-script-armfail',
        armFails: new Error('arm failed'),
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            failPrepReleaseStarted()
            await new Promise<void>((resolve) => {
              unblockFailPrepRelease = resolve
            })
            failPrepReleased = true
          },
        }),
        outputTerminalEditor: failPrepEditor,
      })
      let failPrepSettled = false
      const failPrep = failPrepHarness.run.prepare().then(
        () => undefined,
        (error: unknown) => {
          failPrepSettled = true
          return error
        },
      )
      await failPrepReleaseEntered
      await settle(2)
      assert.equal(failPrepSettled, false)
      failPrepHarness.clock.advance(10_000)
      await settle(6)
      assert.equal(failPrepSettled, true)
      const failPrepError = await failPrep
      assert.ok(failPrepError instanceof StudyError)
      unblockFailPrepRelease()
      await settle(4)
      assert.equal(failPrepReleased, true)

      // Arrange: retried OwnedNodeScriptRun.stop() after first core.stop() fails at 10 s must get a fresh remaining budget for placement.release()
      const { editor: retryEditor } = createFakeEditor()
      let retryReleaseStarted!: () => void
      const retryReleaseEntered = new Promise<void>((resolve) => {
        retryReleaseStarted = resolve
      })
      let unblockRetryRelease!: () => void
      let retryReleased = false
      const retryHarness = createScriptHarness({
        runId: 'bd654323-script-retry',
        holdClose: true,
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            retryReleaseStarted()
            await new Promise<void>((resolve) => {
              unblockRetryRelease = resolve
            })
            retryReleased = true
          },
        }),
        outputTerminalEditor: retryEditor,
      })
      await retryHarness.run.prepare()
      const firstStop = retryHarness.run.stop().catch((error: unknown) => error)
      await settle(4)
      retryHarness.clock.advance(10_000)
      const firstStopError = await firstStop
      assert.ok(firstStopError instanceof StudyError)
      // Advance 2,000 ms then retry stop() once the process group has exited: stop() must wait for release() instead of getting 0 ms budget
      retryHarness.clock.advance(2_000)
      retryHarness.dependencies.isGroupGone = () => true
      retryHarness.process.closeGate.resolve()
      let retryStopSettled = false
      const secondStop = retryHarness.run.stop().then(() => {
        retryStopSettled = true
      })
      await retryReleaseEntered
      await settle(4)
      assert.equal(retryStopSettled, false)
      unblockRetryRelease()
      await secondStop
      assert.equal(retryStopSettled, true)
      assert.equal(retryReleased, true)
    },
  )

  await t.test(
    'OwnedNodeServerRun.stop() counts core.stop() duration, bounds abort during finalizeAfterOpen/assertPortFree without false stop failure, and bounds non-stop prepare() failure',
    async () => {
      // Arrange: server whose close takes 4,000 ms before placement.release() blocks
      const { editor, created } = createFakeEditor()
      let releaseCalls = 0
      let releaseFinished = false
      let unblockRelease!: () => void
      const harness = createHarness({
        runId: 'bd222222-server-partial',
        holdClose: true,
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            releaseCalls += 1
            await new Promise<void>((resolve) => {
              unblockRelease = resolve
            })
            releaseFinished = true
          },
        }),
        outputTerminalEditor: editor,
      })
      await harness.run.prepare()

      // Act: start stop(), spend 4,000 ms in core.stop(), then unblock server.close()
      let stopSettled = false
      const stopping = harness.run.stop().then(() => {
        stopSettled = true
      })
      await settle(4)
      harness.clock.advance(4_000)
      harness.server.closeGate.resolve()
      await settle(6)
      assert.equal(created[0]!.disposed, true)
      assert.equal(releaseCalls, 1)
      assert.equal(stopSettled, false)

      // Remaining budget is 6,000 ms (not a fresh 10,000 ms)
      harness.clock.advance(5_999)
      await settle(4)
      assert.equal(stopSettled, false)
      harness.clock.advance(1)
      await settle(6)

      // Assert: settled at exact total NODE_SERVER_STOP_DEADLINE_MS
      assert.equal(stopSettled, true)
      assert.equal(releaseFinished, false)
      await stopping
      unblockRelease()
      await settle(4)
      assert.equal(releaseFinished, true)
      assert.equal(releaseCalls, 1)

      // Arrange: stop() during finalizeAfterOpen inside openOutputTerminal while placement.release() blocks (must NOT cause false RUNTIME_FAILED stop failure)
      const { editor: finEditor, created: finCreated } = createFakeEditor()
      let finalizeEntered!: () => void
      const finalizeReady = new Promise<void>((resolve) => {
        finalizeEntered = resolve
      })
      let unblockFinRelease!: () => void
      let finReleaseCalls = 0
      let finReleaseFinished = false
      const finHarness = createHarness({
        runId: 'bd333332-finalize-abort',
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: (signal?: AbortSignal): Promise<void> =>
            new Promise<void>((_resolve, reject) => {
              finalizeEntered()
              signal?.addEventListener(
                'abort',
                () => reject(signal.reason ?? new Error('aborted')),
                { once: true },
              )
            }),
          release: async (): Promise<void> => {
            finReleaseCalls += 1
            await new Promise<void>((resolve) => {
              unblockFinRelease = resolve
            })
            finReleaseFinished = true
          },
        }),
        outputTerminalEditor: finEditor,
      })
      const finPreparing = finHarness.run
        .prepare()
        .catch((error: unknown) => error)
      await finalizeReady
      let finStopSettled = false
      const finStopping = finHarness.run.stop().then(() => {
        finStopSettled = true
      })
      await settle(6)
      assert.equal(finCreated[0]!.disposed, true)
      assert.equal(finReleaseCalls, 1)
      assert.equal(finStopSettled, false)
      finHarness.clock.advance(9_999)
      await settle(4)
      assert.equal(finStopSettled, false)
      finHarness.clock.advance(1)
      await settle(6)
      assert.equal(finStopSettled, true)
      const [finPrepError] = await Promise.all([finPreparing, finStopping])
      assert.ok(finPrepError instanceof StudyError)
      assert.equal(finHarness.run.view().state, 'stopped')
      assert.equal(finHarness.run.view().failedStops, 0)
      assert.equal(finHarness.calls.launch, 0)
      unblockFinRelease()
      await settle(4)
      assert.equal(finReleaseFinished, true)
      assert.equal(finReleaseCalls, 1)

      // Arrange: non-stop prepare() failure (portTaken) with blocked placement.release() must reject at NODE_SERVER_STOP_DEADLINE_MS
      const { editor: portEditor, created: portCreated } = createFakeEditor()
      let unblockPortRelease!: () => void
      let portReleaseFinished = false
      const portHarness = createHarness({
        runId: 'bd333334-port-bound',
        portTaken: new StudyError(
          'RUNTIME_FAILED',
          'Port 4100 is already in use',
        ),
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            await new Promise<void>((resolve) => {
              unblockPortRelease = resolve
            })
            portReleaseFinished = true
          },
        }),
        outputTerminalEditor: portEditor,
      })
      let portPrepSettled = false
      const portPrep = portHarness.run.prepare().then(
        () => undefined,
        (error: unknown) => {
          portPrepSettled = true
          return error
        },
      )
      await settle(8)
      assert.equal(portCreated[0]!.disposed, true)
      assert.equal(portPrepSettled, false)
      portHarness.clock.advance(10_000)
      await settle(6)
      assert.equal(portPrepSettled, true)
      const portError = await portPrep
      assert.match(String(portError), /Port 4100 is already in use/)
      unblockPortRelease()
      await settle(4)
      assert.equal(portReleaseFinished, true)
    },
  )

  await t.test(
    'ProcessOutputTerminalSlot.close(bound) and openNodeTestOutputTerminal release/abort bounds handle pending preparePlace, finalizeAfterOpen abort, NaN/0/Infinity, native setTimeout, and sync throws',
    async () => {
      // Arrange: slot.open() blocked inside preparePlace while close(bound) expires on deadline
      const clock = createManualClock()
      const runClock = {
        now: () => clock.now(),
        set: (callback: () => void, delayMs: number): (() => void) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      }
      const { editor: slotEditor, created: slotCreated } = createFakeEditor()
      let placeEntered!: () => void
      const placeReady = new Promise<void>((resolve) => {
        placeEntered = resolve
      })
      let finishPlace!: (placement: OutputTerminalPlacement) => void
      let slotReleaseCalls = 0
      let slotReleased = false
      const slot = new ProcessOutputTerminalSlot()
      const opening = slot.open({
        kind: 'Server',
        runId: 'bd444444-slot-bound',
        editor: slotEditor,
        preparePlace: () =>
          new Promise<OutputTerminalPlacement>((resolve) => {
            placeEntered()
            finishPlace = resolve
          }),
        record: () => undefined,
      })
      await placeReady

      // Act: close(bound) returns at 500 ms while preparePlace is still pending
      let closeSettled = false
      const closing = slot
        .close({ clock: runClock, timeoutMs: 500 })
        .then(() => {
          closeSettled = true
        })
      clock.advance(499)
      await settle(4)
      assert.equal(closeSettled, false)
      clock.advance(1)
      await settle(4)
      assert.equal(closeSettled, true)
      await closing

      // Once preparePlace eventually unblocks, openAndAttach disposes and hands off release without blocking open()
      finishPlace({
        viewColumn: 1,
        finalizeAfterOpen: async () => undefined,
        release: async (): Promise<void> => {
          slotReleaseCalls += 1
          slotReleased = true
        },
      })
      await opening
      await slot.close()
      assert.equal(slotReleaseCalls, 1)
      assert.equal(slotReleased, true)
      assert.equal(slotCreated[0]!.disposed, true)

      // Arrange: openNodeTestOutputTerminal release(bound) with manual clock, 0/NaN/Infinity bounds, and native setTimeout fallback
      const { editor: testEditor } = createFakeEditor()
      let unblockTestRelease!: () => void
      let testReleaseCalls = 0
      let testReleased = false
      const opened = await openNodeTestOutputTerminal({
        signal: new AbortController().signal,
        createTerminal: (location) =>
          new NodeTestOutputTerminal(
            'bd555555-test',
            testEditor,
            undefined,
            location,
          ),
        preparePlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            testReleaseCalls += 1
            await new Promise<void>((resolve) => {
              unblockTestRelease = resolve
            })
            testReleased = true
          },
        }),
        runId: '12345678-test',
        onClosedByLearner: () => undefined,
        onPlacementFallback: () => undefined,
      })
      opened.terminal.dispose()
      // 0 ms and NaN return immediately without hanging
      await opened.release({ clock: runClock, timeoutMs: 0 })
      await opened.release({ clock: runClock, timeoutMs: Number.NaN })
      assert.equal(testReleaseCalls, 1)
      assert.equal(testReleased, false)
      // Finite positive bound waits exact duration on clock
      let testReleaseSettled = false
      const releasing = opened
        .release({ clock: runClock, timeoutMs: 250 })
        .then(() => {
          testReleaseSettled = true
        })
      clock.advance(249)
      await settle(4)
      assert.equal(testReleaseSettled, false)
      clock.advance(1)
      await settle(4)
      assert.equal(testReleaseSettled, true)
      assert.equal(testReleased, false)
      await releasing
      // Native setTimeout fallback (no clock injected) bounds cleanly
      await opened.release({ timeoutMs: 5 })
      assert.equal(testReleased, false)
      // Infinity awaits full settlement once unblocked
      let infinitySettled = false
      const infinityRelease = opened
        .release({ clock: runClock, timeoutMs: Number.POSITIVE_INFINITY })
        .then(() => {
          infinitySettled = true
        })
      await settle(4)
      assert.equal(infinitySettled, false)
      unblockTestRelease()
      await infinityRelease
      assert.equal(infinitySettled, true)
      assert.equal(testReleased, true)
      assert.equal(testReleaseCalls, 1)

      // Arrange: aborting openNodeTestOutputTerminal during finalizeAfterOpen with blocked placement.release() is bounded by releaseBound
      const { editor: testAbortEditor, created: testAbortCreated } =
        createFakeEditor()
      const testAbort = new AbortController()
      let testFinEntered!: () => void
      const testFinReady = new Promise<void>((resolve) => {
        testFinEntered = resolve
      })
      let unblockTestAbortRelease!: () => void
      let testAbortReleased = false
      const pendingTestOpen = openNodeTestOutputTerminal({
        signal: testAbort.signal,
        createTerminal: (location) =>
          new NodeTestOutputTerminal(
            'bd555556-test-abort',
            testAbortEditor,
            undefined,
            location,
          ),
        preparePlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: (signal?: AbortSignal): Promise<void> =>
            new Promise<void>((_resolve, reject) => {
              testFinEntered()
              signal?.addEventListener(
                'abort',
                () => reject(signal.reason ?? new Error('test aborted')),
                { once: true },
              )
            }),
          release: async (): Promise<void> => {
            await new Promise<void>((resolve) => {
              unblockTestAbortRelease = resolve
            })
            testAbortReleased = true
          },
        }),
        runId: '12345678-test',
        onClosedByLearner: () => undefined,
        releaseBound: { clock: runClock, timeoutMs: 300 },
        onPlacementFallback: () => undefined,
      })
      await testFinReady
      testAbort.abort(new Error('test run stopped'))
      let testAbortSettled = false
      const caughtTestAbort = pendingTestOpen.then(
        () => undefined,
        (error: unknown) => {
          testAbortSettled = true
          return error
        },
      )
      await settle(4)
      assert.equal(testAbortCreated[0]!.disposed, true)
      assert.equal(testAbortSettled, false)
      clock.advance(300)
      await settle(4)
      assert.equal(testAbortSettled, true)
      assert.match(String(await caughtTestAbort), /test run stopped/)
      unblockTestAbortRelease()
      await settle(4)
      assert.equal(testAbortReleased, true)

      // Arrange: synchronous throws in placement.release() are isolated and never reject release(bound) or close(bound)
      const { editor: syncThrowEditor } = createFakeEditor()
      const syncThrowOpened = await openNodeTestOutputTerminal({
        signal: new AbortController().signal,
        createTerminal: (location) =>
          new NodeTestOutputTerminal(
            'bd555557-sync-throw',
            syncThrowEditor,
            undefined,
            location,
          ),
        preparePlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: (): Promise<void> => {
            throw new Error('sync release failure')
          },
        }),
        runId: '12345678-test',
        onClosedByLearner: () => undefined,
        onPlacementFallback: () => undefined,
      })
      syncThrowOpened.terminal.dispose()
      await syncThrowOpened.release({ clock: runClock, timeoutMs: 0 })
    },
  )

  await t.test(
    'non-abort finalizeAfterOpen failure wakes immediately on mid-wait stop() abort and shares one release deadline across subsequent portTaken failure',
    async () => {
      // Arrange (Case A): non-abort finalizeAfterOpen fails and blocks in placement.release(); mid-wait stop() must wake immediately without waiting full 10 s or journaling unavailable
      const { editor: wakeEditor } = createFakeEditor()
      let wakeReleaseEntered!: () => void
      const wakeReleaseReady = new Promise<void>((resolve) => {
        wakeReleaseEntered = resolve
      })
      let unblockWakeRelease!: () => void
      let wakeReleaseFinished = false
      const wakeHarness = createHarness({
        runId: 'bd777771-nonabort-wake',
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => {
            throw new Error('window unfocused during lock')
          },
          release: async (): Promise<void> => {
            wakeReleaseEntered()
            await new Promise<void>((resolve) => {
              unblockWakeRelease = resolve
            })
            wakeReleaseFinished = true
          },
        }),
        outputTerminalEditor: wakeEditor,
      })
      let wakePrepareError: unknown
      const wakePrepare = wakeHarness.run.prepare().catch((error: unknown) => {
        wakePrepareError = error
      })
      await wakeReleaseReady
      // Advance 2,000 ms into the non-abort release wait, then call stop(): prepare() must unwind immediately instead of sitting for the remaining 8,000 ms
      wakeHarness.clock.advance(2_000)
      let wakeStopSettled = false
      const wakeStop = wakeHarness.run.stop().then(() => {
        wakeStopSettled = true
      })
      await settle(6)
      assert.ok(wakePrepareError instanceof StudyError)
      assert.equal(
        wakeHarness.events.some(
          (entry) => entry.type === 'node-server.output-surface-unavailable',
        ),
        false,
      )
      assert.equal(wakeStopSettled, false)
      // Stop bounds the handed-off release cleanly at NODE_SERVER_STOP_DEADLINE_MS from stop() without false stop failure
      wakeHarness.clock.advance(10_000)
      await wakeStop
      await wakePrepare
      assert.equal(wakeStopSettled, true)
      assert.equal(wakeHarness.run.view().state, 'stopped')
      unblockWakeRelease()
      await settle(4)
      assert.equal(wakeReleaseFinished, true)

      // Arrange (Case B): non-abort finalizeAfterOpen spends its 10 s releaseBound on wedged release(), then portTaken fails; prepare() must reject at 10,000 ms, NOT 20,000 ms
      const { editor: singleBudgetEditor } = createFakeEditor()
      let singleReleaseCalls = 0
      let singleReleaseEntered!: () => void
      const singleReleaseReady = new Promise<void>((resolve) => {
        singleReleaseEntered = resolve
      })
      let unblockSingleRelease!: () => void
      let singleReleaseFinished = false
      const singleBudgetHarness = createHarness({
        runId: 'bd777772-single-budget',
        portTaken: new StudyError(
          'RUNTIME_FAILED',
          'Port 4100 is already in use',
        ),
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => {
            throw new Error('terminal lock refused')
          },
          release: async (): Promise<void> => {
            singleReleaseCalls += 1
            singleReleaseEntered()
            await new Promise<void>((resolve) => {
              unblockSingleRelease = resolve
            })
            singleReleaseFinished = true
          },
        }),
        outputTerminalEditor: singleBudgetEditor,
      })
      let singleBudgetSettled = false
      let singleBudgetError: unknown
      const singlePrepare = singleBudgetHarness.run.prepare().then(
        () => undefined,
        (error: unknown) => {
          singleBudgetSettled = true
          singleBudgetError = error
        },
      )
      await singleReleaseReady
      singleBudgetHarness.clock.advance(9_999)
      await settle(4)
      assert.equal(singleBudgetSettled, false)
      // At exactly NODE_SERVER_STOP_DEADLINE_MS (10,000 ms), openOutputTerminal gives up, portTaken fails, and slot.close() does NOT spend a second 10,000 ms wait
      singleBudgetHarness.clock.advance(1)
      await settle(8)
      assert.equal(singleBudgetSettled, true)
      assert.ok(singleBudgetError instanceof StudyError)
      assert.equal(singleReleaseCalls, 1)
      await singlePrepare
      unblockSingleRelease()
      await settle(4)
      assert.equal(singleReleaseFinished, true)
    },
  )

  await t.test(
    'openNodeTestOutputTerminal bounds post-preparePlace abort release and isolates throwing terminal.dispose()',
    async () => {
      // Arrange: signal aborts inside preparePlace after returning a placement whose release() hangs
      const clock = createManualClock()
      const runClock = {
        now: () => clock.now(),
        set: (callback: () => void, delayMs: number): (() => void) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      }
      const abort = new AbortController()
      let unblockPostPrepareRelease!: () => void
      let postPrepareReleased = false
      let postPrepareSettled = false
      const caught = openNodeTestOutputTerminal({
        signal: abort.signal,
        createTerminal: () => {
          throw new Error('should not create terminal after abort')
        },
        preparePlace: async () => {
          abort.abort(new Error('cancelled right after reserve'))
          return {
            viewColumn: 1,
            finalizeAfterOpen: async () => undefined,
            release: async (): Promise<void> => {
              await new Promise<void>((resolve) => {
                unblockPostPrepareRelease = resolve
              })
              postPrepareReleased = true
            },
          }
        },
        releaseBound: { clock: runClock, timeoutMs: 250 },
        runId: '12345678-test',
        onClosedByLearner: () => undefined,
        onPlacementFallback: () => undefined,
      }).then(
        () => undefined,
        (error: unknown) => {
          postPrepareSettled = true
          return error
        },
      )
      await settle(4)
      assert.equal(postPrepareSettled, false)
      clock.advance(250)
      await settle(4)
      assert.equal(postPrepareSettled, true)
      assert.match(String(await caught), /cancelled right after reserve/)
      unblockPostPrepareRelease()
      await settle(4)
      assert.equal(postPrepareReleased, true)

      // Arrange: terminal.dispose() throwing during ready() failure must not mask the root error or skip release()
      let disposeFailureReleased = false
      await assert.rejects(
        openNodeTestOutputTerminal({
          signal: new AbortController().signal,
          createTerminal: () =>
            ({
              terminal: { name: 'Codebook · Test output throw01' },
              ready: async () => {
                throw new Error('terminal ready failed')
              },
              dispose: () => {
                throw new Error('host dispose failed')
              },
            }) as unknown as NodeTestOutputTerminal,
          preparePlace: async () => ({
            viewColumn: 1,
            finalizeAfterOpen: async () => undefined,
            release: async (): Promise<void> => {
              disposeFailureReleased = true
            },
          }),
          runId: '12345678-test',
          onClosedByLearner: () => undefined,
          onPlacementFallback: () => undefined,
        }),
        /terminal ready failed/,
      )
      assert.equal(disposeFailureReleased, true)
    },
  )

  await t.test(
    'openBestEffortOutputTerminal cancels releaseBound timer immediately on mid-wait abort, openNodeTestOutputTerminal forwards noteTerminalClosed, and RunOutputTerminal.dispose() stays retryable on throw',
    async () => {
      // Arrange (Case A): track active clock timers during non-abort release wait and abort mid-wait
      let activeTimers = 0
      const trackingClock = {
        now: () => 0,
        set: (_callback: () => void, _delayMs: number): (() => void) => {
          activeTimers += 1
          let cancelled = false
          return (): void => {
            if (!cancelled) {
              cancelled = true
              activeTimers -= 1
            }
          }
        },
      }
      const { editor: cancelEditor } = createFakeEditor()
      const abort = new AbortController()
      let releaseEntered!: () => void
      const releaseReady = new Promise<void>((resolve) => {
        releaseEntered = resolve
      })
      let unblockRelease!: () => void
      const opening = openBestEffortOutputTerminal({
        name: 'Codebook · Script output timer001',
        editor: cancelEditor,
        signal: abort.signal,
        releaseBound: { clock: trackingClock, timeoutMs: 10_000 },
        preparePlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => {
            throw new Error('lock failed before abort')
          },
          release: async (): Promise<void> => {
            releaseEntered()
            await new Promise<void>((resolve) => {
              unblockRelease = resolve
            })
          },
        }),
        onUnexpectedClose: () => undefined,
        onUnavailable: () => undefined,
      })
      await releaseReady
      await settle(2)
      assert.equal(activeTimers, 1)

      // Act (Case A): abort mid-wait without advancing clock
      abort.abort(new Error('mid-wait stop'))
      await assert.rejects(opening, /mid-wait stop/)

      // Assert (Case A): deadline timer was cancelled immediately on abort
      assert.equal(activeTimers, 0)
      unblockRelease()
      await settle(2)

      // Arrange (Case B): openNodeTestOutputTerminal wires placement.noteTerminalClosed on unexpected close
      const { editor: testEditor, created: testCreated } = createFakeEditor()
      let notedClosedCalls = 0
      let unexpectedCloseCalls = 0
      const openedTest = await openNodeTestOutputTerminal({
        signal: new AbortController().signal,
        createTerminal: (location, onPlacementTerminalClosed) =>
          new NodeTestOutputTerminal(
            'nt-note-close-01',
            testEditor,
            () => {
              onPlacementTerminalClosed?.()
              unexpectedCloseCalls += 1
            },
            location,
          ),
        preparePlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async () => undefined,
          noteTerminalClosed: (): void => {
            notedClosedCalls += 1
          },
        }),
        runId: '12345678-test',
        onClosedByLearner: () => undefined,
        onPlacementFallback: () => undefined,
      })
      // Act (Case B): user manually dismisses the test output terminal tab
      testCreated[0]!.pty.close()
      // Assert (Case B): placement.noteTerminalClosed ran immediately alongside onUnexpectedClose
      assert.equal(notedClosedCalls, 1)
      assert.equal(unexpectedCloseCalls, 1)
      openedTest.terminal.dispose()
      await openedTest.release()

      // Arrange (Case C): native terminal.dispose() throws once then succeeds on retry; emitter must dispose once on call 1 and native dispose must retry cleanly on call 2
      let nativeDisposeCalls = 0
      let emitterDisposeCalls = 0
      const retryEditor = {
        window: {
          createTerminal: (options: {
            name: string
            pty: { open(): void; close(): void; onDidWrite: unknown }
          }) => {
            queueMicrotask(() => options.pty.open())
            return {
              name: options.name,
              show: () => undefined,
              dispose: (): void => {
                nativeDisposeCalls += 1
                if (nativeDisposeCalls === 1)
                  throw new Error('transient native terminal dispose error')
              },
            }
          },
        },
        EventEmitter: class {
          event = () => ({ dispose: () => undefined })
          fire(): void {}
          dispose(): void {
            emitterDisposeCalls += 1
          }
        },
      }
      const retryTerminal = new RunOutputTerminal({
        name: 'Codebook · Test output retry001',
        editor: retryEditor as unknown as ConstructorParameters<
          typeof RunOutputTerminal
        >[0]['editor'],
        strictSequence: false,
      })
      await retryTerminal.ready(new AbortController().signal)
      // Act & Assert (Case C)
      assert.throws(
        () => retryTerminal.dispose(),
        /transient native terminal dispose error/,
      )
      assert.equal(nativeDisposeCalls, 1)
      assert.equal(emitterDisposeCalls, 1)
      retryTerminal.dispose()
      assert.equal(nativeDisposeCalls, 2)
      assert.equal(emitterDisposeCalls, 1)
      retryTerminal.dispose()
      assert.equal(nativeDisposeCalls, 2)

      // Arrange (Case D): OwnedNodeServerRun.stop() retries native terminal.dispose() on repeat stop() after a transient throw, and fires placement.noteTerminalClosed only when pty.close() actually closes the terminal
      let slotDisposeCalls = 0
      let slotReleaseCalls = 0
      let slotNotedClosed = 0
      const slotRetryEditor = {
        window: {
          createTerminal: (options: {
            name: string
            pty: { open(): void; close(): void; onDidWrite: unknown }
          }) => {
            queueMicrotask(() => options.pty.open())
            return {
              name: options.name,
              show: (): void => undefined,
              dispose: (): void => {
                slotDisposeCalls += 1
                if (slotDisposeCalls === 1)
                  throw new Error('transient slot dispose error')
                options.pty.close()
              },
            }
          },
        },
        EventEmitter: class {
          event = () => ({ dispose: (): void => undefined })
          fire(): void {}
          dispose(): void {}
        },
      }
      const retryRunHarness = createHarness({
        runId: 'bd777779-stop-retry',
        outputTerminalEditor:
          slotRetryEditor as unknown as OutputTerminalEditor,
        prepareOutputTerminalPlace: async () => ({
          viewColumn: 1,
          finalizeAfterOpen: async () => undefined,
          release: async (): Promise<void> => {
            slotReleaseCalls += 1
          },
          noteTerminalClosed: (): void => {
            slotNotedClosed += 1
          },
        }),
      })
      await retryRunHarness.run.prepare()
      // Act 1: first stop() hits transient native dispose throw -> does NOT release or falsely confirm close yet
      await retryRunHarness.run.stop()
      assert.equal(slotDisposeCalls, 1)
      assert.equal(slotReleaseCalls, 0)
      assert.equal(slotNotedClosed, 0)
      // Act 2: repeat stop() retries native dispose through public stop(), succeeds, confirms pty close via noteTerminalClosed, and runs placement.release() once
      await retryRunHarness.run.stop()
      assert.equal(slotDisposeCalls, 2)
      assert.equal(slotNotedClosed, 1)
      assert.equal(slotReleaseCalls, 1)
    },
  )

  // Value: protects=PR #439 hosted CodeRabbit Major on OwnedNodeTestRun stop deadline: OwnedNodeTestRun.stop() records its absolute stop deadline BEFORE aborting prepare() so time spent unwinding startDebugging() or finalizeAfterOpen() is subtracted from the terminal-release wait budget in both releaseOwned() and openNodeTestOutputTerminal's catch path, while non-stop prepare failures keep an independent 10 s bound; fails_when=releaseOwned() starts a fresh 10 s clock after prepare() finishes or openNodeTestOutputTerminal uses a fixed 10 s releaseBound, letting Stop wait ~13 s past its 10 s deadline; seam=loadModule on ownedNodeTestRun.js with real openNodeTestOutputTerminal and mocked performance.now; no_claim=Vitest/Bun process execution
  await t.test(
    'OwnedNodeTestRun.stop() shares one stop-start deadline across prepare unwind and terminal release, while non-stop prepare failures keep an independent 10 s bound',
    async () => {
      const origNow = performance.now.bind(performance)
      let nowMs = 1_000
      performance.now = (): number => nowMs
      const tempDirs: string[] = []

      const runScenario = async (
        mode:
          | 'stop-during-attach'
          | 'stop-during-finalize'
          | 'non-stop-finalize-error'
          | 'stop-joins-cleanup',
      ) => {
        const reportDir = await mkdtemp(join(tmpdir(), 'codebook-c174-stop-'))
        tempDirs.push(reportDir)
        const capturedReleaseBounds: Array<number | undefined> = []
        const capturedOpenBounds: Array<number | undefined> = []
        let unblockStartDebugging!: () => void
        let startDebuggingEntered!: () => void
        const startDebuggingReady = new Promise<void>((resolveReady) => {
          startDebuggingEntered = resolveReady
        })
        let unblockFinalize!: () => void
        let finalizeEntered!: () => void
        const finalizeReady = new Promise<void>((resolveReady) => {
          finalizeEntered = resolveReady
        })
        let unblockOwnedClose!: () => void
        let ownedCloseEntered!: () => void
        const ownedCloseReady = new Promise<void>((resolveReady) => {
          ownedCloseEntered = resolveReady
        })
        const fakeEditor = createFakeEditor()
        const vscodeStub = {
          ViewColumn: { One: 1 },
          Uri: { file: (fsPath: string) => ({ fsPath }) },
          workspace: {
            textDocuments: [],
            getWorkspaceFolder: () => undefined,
          },
          window: fakeEditor.editor.window,
          EventEmitter: fakeEditor.editor.EventEmitter,
          debug: {
            breakpoints: [],
            registerDebugAdapterTrackerFactory: () => ({
              dispose: () => undefined,
            }),
            onDidTerminateDebugSession: () => ({ dispose: () => undefined }),
            startDebugging: async (): Promise<boolean> => {
              if (mode === 'stop-joins-cleanup') return false
              startDebuggingEntered()
              await new Promise<void>((resolveDone) => {
                unblockStartDebugging = resolveDone
              })
              return false
            },
            stopDebugging: async (): Promise<void> => undefined,
          },
        }
        const ownedModule = await loadModule<typeof OwnedNodeTestRunModule>(
          resolve(__dirname, '../ownedNodeTestRun.js'),
          {
            vscode: vscodeStub,
            './ownedRepositoryBreakpoint': {
              OwnedRepositoryBreakpoint: class {
                remove(): void {}
              },
              OwnedBreakpointMovedError: class extends Error {},
            },
            './utils/prepareBunTestLaunch': {
              prepareBunTestLaunch: async () => ({
                runner: 'bun-test',
                workspace: '/repo',
                program: '/opt/bun/bin/bun',
                args: ['test'],
                cwd: '/repo',
                workingFolder: '/repo',
                stops: [
                  {
                    file: '/repo/src/example.ts',
                    source: { path: 'src/example.ts', line: 1, column: 1 },
                  },
                ],
                report: {
                  directory: reportDir,
                  file: join(reportDir, 'r.json'),
                },
                execution: {
                  bunVersion: '1.4.5',
                  testFile: 'test/example.test.ts',
                  testTitles: ['works'],
                },
              }),
              verifyBunTestWorkingFolder: async () => undefined,
              verifyBunTestFile: async () => undefined,
            },
            './utils/launchNodeTest': {
              launchNodeTest: async () => ({
                processGroup: 9101,
                inspectorEndpoint: async () => 'ws://127.0.0.1:59101/owned',
                elapsedMs: () => 10,
                output: () => '',
                result: async () => ({
                  exitCode: 0,
                  signal: null,
                  output: '',
                }),
                waitForExit: async () => undefined,
                close: async (): Promise<void> => {
                  if (mode !== 'stop-joins-cleanup') return
                  ownedCloseEntered()
                  await new Promise<void>((resolveDone) => {
                    unblockOwnedClose = resolveDone
                  })
                },
              }),
            },
            './utils/openRunOutputTerminal': {
              openNodeTestOutputTerminal: async (
                input: Parameters<typeof openNodeTestOutputTerminal>[0],
              ) => {
                const wrappedInput = {
                  ...input,
                  releaseBound:
                    typeof input.releaseBound === 'function'
                      ? () => {
                          const resolved = (
                            input.releaseBound as () => OutputTerminalCloseBound
                          )()
                          capturedOpenBounds.push(resolved.timeoutMs)
                          return { ...resolved, timeoutMs: 0 }
                        }
                      : input.releaseBound
                        ? (() => {
                            capturedOpenBounds.push(
                              input.releaseBound.timeoutMs,
                            )
                            return { ...input.releaseBound, timeoutMs: 0 }
                          })()
                        : undefined,
                }
                const opened = await openNodeTestOutputTerminal(wrappedInput)
                return {
                  terminal: opened.terminal,
                  release: async (
                    bound?: OutputTerminalCloseBound,
                  ): Promise<void> => {
                    capturedReleaseBounds.push(bound?.timeoutMs)
                    await opened.release(
                      bound ? { ...bound, timeoutMs: 0 } : undefined,
                    )
                  },
                }
              },
            },
          },
        )
        const config = {
          version: 1,
          adapter: 'bun-test',
          book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
          testFile: 'test/example.test.ts',
          testTitles: ['works'],
          testHash: '0'.repeat(64),
          source: {
            path: 'src/example.ts',
            line: 1,
            column: 1,
            hash: '0'.repeat(64),
          },
          inspections: [],
        } as unknown as NodeTestConfiguration
        const plan = {
          runner: 'bun-test',
          workingFolder: '/repo',
          testPath: './test/example.test.ts',
          bunfigIdentity: undefined,
          bun: { executable: '/opt/bun/bin/bun', version: '1.4.5' },
          summary: {
            bunVersion: '1.4.5',
            testFile: 'test/example.test.ts',
            testTitles: ['works'],
          },
        } as unknown as NodeTestExecutionPlan
        const run = new ownedModule.OwnedNodeTestRun(
          '/repo',
          config,
          '',
          () => undefined,
          [],
          plan,
          undefined,
          async () => ({
            viewColumn: 1,
            finalizeAfterOpen: async (): Promise<void> => {
              if (mode === 'stop-during-finalize') {
                finalizeEntered()
                await new Promise<void>((resolveDone) => {
                  unblockFinalize = resolveDone
                })
                throw new Error('finalize aborted after unwind')
              }
              if (mode === 'non-stop-finalize-error')
                throw new Error('finalize failed without stop')
            },
            release: async () => undefined,
          }),
        )
        return {
          run,
          capturedReleaseBounds,
          capturedOpenBounds,
          startDebuggingReady,
          finalizeReady,
          ownedCloseReady,
          unblockStartDebugging: (): void => unblockStartDebugging(),
          unblockFinalize: (): void => unblockFinalize(),
          unblockOwnedClose: (): void => unblockOwnedClose(),
        }
      }

      try {
        // Case 1: stop() called while startDebugging() takes 3_000 ms to unwind -> releaseOwned() passes remaining 7_000 ms (not 10_000 ms)
        nowMs = 1_000
        const attachCase = await runScenario('stop-during-attach')
        const preparingAttach = attachCase.run.prepare()
        await Promise.race([
          attachCase.startDebuggingReady,
          preparingAttach.then(
            () => {
              throw new Error(
                'prepare unexpectedly resolved before startDebugging',
              )
            },
            (error: unknown) => {
              throw error
            },
          ),
        ])
        const attachSettled = preparingAttach.catch(() => undefined)
        const stoppingAttach = attachCase.run.stop()
        // A second concurrent stop() arriving later must keep the earliest active deadline (11_000 ms), not extend it.
        nowMs = 2_500
        const stoppingAttachConcurrent = attachCase.run.stop()
        nowMs = 4_000
        attachCase.unblockStartDebugging()
        await Promise.all([
          attachSettled,
          stoppingAttach,
          stoppingAttachConcurrent,
        ])
        assert.deepEqual(attachCase.capturedReleaseBounds, [7_000])

        // Case 2: stop() called while openNodeTestOutputTerminal finalizeAfterOpen() takes 3_000 ms to unwind -> catch release receives remaining 7_000 ms (not 10_000 ms)
        nowMs = 2_000
        const finalizeCase = await runScenario('stop-during-finalize')
        const preparingFinalize = finalizeCase.run.prepare()
        await Promise.race([
          finalizeCase.finalizeReady,
          preparingFinalize.then(
            () => {
              throw new Error('prepare unexpectedly resolved before finalize')
            },
            (error: unknown) => {
              throw error
            },
          ),
        ])
        const finalizeSettled = preparingFinalize.catch(() => undefined)
        const stoppingFinalize = finalizeCase.run.stop()
        nowMs = 5_000
        finalizeCase.unblockFinalize()
        await Promise.all([finalizeSettled, stoppingFinalize])
        assert.deepEqual(finalizeCase.capturedOpenBounds, [7_000])

        // Case 3: non-stop prepare() failure inside finalizeAfterOpen() keeps an independent 10_000 ms release budget
        nowMs = 3_000
        const nonStopCase = await runScenario('non-stop-finalize-error')
        await assert.rejects(() => nonStopCase.run.prepare())
        assert.deepEqual(nonStopCase.capturedOpenBounds, [10_000])

        // Case 4: stop() joining an in-flight non-stop cleanup preserves the earlier cleanup deadline instead of extending it by another 10_000 ms
        nowMs = 1_000
        const joinCase = await runScenario('stop-joins-cleanup')
        const failingPrepare = joinCase.run.prepare()
        const failingPrepareSettled = failingPrepare.catch(() => undefined)
        await joinCase.ownedCloseReady
        nowMs = 9_000
        const joiningStop = joinCase.run.stop()
        joinCase.unblockOwnedClose()
        await Promise.all([failingPrepareSettled, joiningStop])
        assert.deepEqual(joinCase.capturedReleaseBounds, [2_000])
      } finally {
        performance.now = origNow
        await Promise.all(tempDirs.map((dir) => removeTestFolder(dir)))
      }
    },
  )
})

// protects=the learner reads what a run sends before each send: its variables at the start, then each request with its headers, never a secret of its path; fails_when=a line is missing, comes after the bytes, or prints the token; no_claim=a run with one plain request, which prints nothing of its own
test("the server's output terminal says which variables the server starts with and what each request sends", async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  const harness = createHarness({
    env: { STREAM_LIMIT: '1' },
    request: {
      method: 'GET',
      path: '/stream?token=abc',
      headers: { 'accept-language': 'xx' },
    },
    additionalRequests: [
      {
        method: 'POST',
        path: '/message',
        contentType: 'text/plain',
        body: 'hi',
      },
    ],
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async () => undefined,
    }),
    outputTerminalEditor: editor,
  })
  // Act
  await harness.run.prepare()
  await harness.run.sendRequest('first')
  await harness.run.sendRequest('second')
  const lines = created[0]!.chunks.join('').split('\r\n')
  await harness.run.stop()
  // Assert
  assert.deepEqual(
    lines.filter((line) => line.startsWith('Codebook')),
    [
      'Codebook starts the server with STREAM_LIMIT=1.',
      'Codebook sends request 1 of 2: GET /stream?token=[masked] with accept-language: xx.',
      'Codebook sends request 2 of 2: POST /message with a body of 2 bytes.',
    ],
  )
})

// Value: protects=a learner who sees no pause: the server's output terminal says that a stop was there and that the server ran on, why one stands all the same, and what a long hold means for an answer of 500; fails_when=the terminal stays silent about any of them; no_claim=the terminal's place in the editor
test('the server output terminal tells a recorded stop, why one stands, and how long stops held a request that failed', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  let isClosed = false
  const history = new Proxy({} as NodeServerHistorySink, {
    get: (_target, name) => () => name === 'takesNothing' && isClosed,
  })
  const harness = createHarness({
    recording: [true],
    history,
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async () => undefined,
    }),
    outputTerminalEditor: editor,
  })
  await harness.run.prepare()
  await harness.run.sendRequest('key-1')

  // Act
  harness.debug.hit(0)
  await until(harness, ({ captures }) => captures[0]?.heldMs !== undefined)
  isClosed = true
  harness.debug.hit(0)
  const kept = await until(harness, (view) => view.pause !== undefined)
  harness.clock.advance(14_900)
  await harness.run.continue(kept.pause!)
  harness.sender.response.resolve({
    status: 500,
    body: 'TIMEOUT',
    bodyBytes: 7,
    readCut: false,
    elapsedMs: 15_000,
  })
  await until(harness, (view) => view.state === 'responded')

  // Assert
  const text = created[0]!.chunks.join('')
  assert.ok(
    text.includes(
      'Codebook recorded stop 1 (src/routes/users.ts:14) and let the server run on after 0 ms.',
    ),
    text,
  )
  assert.ok(
    text.includes(
      "The server stands at stop 1 (src/routes/users.ts:14) until somebody continues it, because this run's history takes no more entries.",
    ),
    text,
  )
  assert.ok(
    text.includes(
      "Stops held the server for 14.9 s of this request, and the application's own limits (timeouts, deadlines) went on meanwhile; Codebook cannot tell whether that changed the outcome.",
    ),
    text,
  )
  await harness.run.stop()
})

// Value: protects=the learner's reading of the terminal: what the server printed before a stop stands above the sentence about it, and its error above the sentence about the long hold; fails_when=Codebook's sentence goes ahead of lines that wait for the answer to be masked; why_new=both sentences went to the terminal at once, the server's lines only with the answer; seam=the test's request sender and clock; no_claim=the sentence about a request that goes out, which is written before its first byte
test('the server output terminal tells a recorded stop and a long hold below the lines the server printed before them', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  const history = new Proxy({} as NodeServerHistorySink, {
    get: () => () => false,
  })
  const harness = createHarness({
    useRealOutputCapture: true,
    recording: [true],
    additionalRequests: [
      { method: 'GET', path: '/cart', carries: { cookies: true } },
    ],
    history,
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async () => undefined,
    }),
    outputTerminalEditor: editor,
  })
  await harness.run.prepare()
  await harness.run.sendRequest('key-1')
  const resume = defer<void>()
  harness.debug.resumeGate = resume.promise

  // Act
  await harness.emitOutput('looks up the cart\n')
  harness.debug.hit(0)
  await waitUntil(
    () => harness.order.includes('resume:1') || undefined,
    'the continue of the recorded stop',
  )
  harness.clock.advance(14_900)
  resume.resolve()
  await until(harness, ({ captures }) => captures[0]?.heldMs !== undefined)
  await harness.emitOutput('Error: TIMEOUT\n', 'stderr')
  const [exchange] = harness.sender.exchanges
  exchange?.onSetCookie?.(['cart=k7Q2xW9bL4k7Q2xW9bL4; Path=/'])
  exchange?.onHead?.({ status: 500 })
  harness.sender.response.resolve({
    status: 500,
    body: 'TIMEOUT',
    bodyBytes: 7,
    readCut: false,
    elapsedMs: 15_000,
  })
  await until(harness, (view) => view.state === 'responded')
  await harness.run.stop()

  // Assert
  const lines = created[0]!.chunks.join('').split('\r\n')
  const placeOf = (start: string): number =>
    lines.findIndex((line) => line.startsWith(start))
  const places = [
    placeOf('Codebook sends request 1'),
    placeOf('looks up the cart'),
    placeOf('Codebook recorded stop 1'),
    placeOf('Error: TIMEOUT'),
    placeOf('Stops held the server for 14.9 s'),
  ]
  assert.equal(places.includes(-1), false, lines.join('\n'))
  assert.deepEqual(
    places,
    [...places].sort((left, right) => left - right),
    lines.join('\n'),
  )
})
