import assert from 'node:assert/strict'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import {
  NodeTestOutputTerminal,
  RunOutputTerminal,
  type OutputTerminalEditor,
  type OutputTerminalPlacement,
} from '../nodeTestOutputTerminal'
import {
  openBestEffortOutputTerminal,
  openNodeTestOutputTerminal,
} from '../utils/openRunOutputTerminal'

import { createScriptHarness, settle } from './utils/nodeScriptRunHarness'
import { createHarness, until } from './utils/nodeServerRunHarness'

function createFakeEditor(options: { autoOpen?: boolean } = {}) {
  const autoOpen = options.autoOpen ?? true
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
      this.listeners.clear()
    }
  }
  const editor: OutputTerminalEditor = {
    EventEmitter: FakeEmitter,
    window: {
      createTerminal: ((
        terminalOptions: vscode.ExtensionTerminalOptions,
      ): vscode.Terminal => {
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
            if (!entry.disposed) terminalOptions.pty.open(undefined)
          })
        }
        return {
          name: terminalOptions.name,
          show(): void {
            entry.showCalls++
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
  return { editor, created }
}

// Value: protects=editor-area terminal creation with `TerminalEditorLocationOptions` and `isTransient: true`, non-strict benign user close, and CRLF line conversion; fails_when=RunOutputTerminal omits `isTransient: true`, loses `location`, throws on writes after benign user close, or skips `\r\n` normalization; no_claim=real VS Code/Cursor terminal renderer rendering
test('RunOutputTerminal opens as a transient editor-area terminal and ignores writes cleanly after benign user close', async () => {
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
})

// Value: protects=two-phase open order (`preparePlace` -> `createTerminal` -> `ready` -> `finalizeAfterOpen`) and orphan-group release when `finalizeAfterOpen` fails in `openBestEffortOutputTerminal`; fails_when=terminal opens after locking, an error fails the non-page run instead of journaling unavailable, or a reserved empty group leaks without `release()`; no_claim=real editor group locking
test('openBestEffortOutputTerminal runs reserve -> create -> ready -> finalize in order and releases reserved group on failure', async () => {
  // Arrange: success order check
  const order: string[] = []
  const { editor, created } = createFakeEditor()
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

  // Assert: exact order and idempotent close
  assert.deepEqual(order, ['reserve', 'finalize', 'release'])
  assert.equal(unavailableErrors, 0)
  assert.deepEqual(created[0]!.chunks, ['hello\r\n'])
  assert.equal(created[0]!.disposed, true)

  // Arrange: finalize failure must dispose terminal, release reserved group, and return undefined
  const failureOrder: string[] = []
  const { editor: editor2, created: created2 } = createFakeEditor()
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
  assert.deepEqual(failureOrder, ['reserve', 'finalize-throw', 'release'])
  assert.equal(created2[0]!.disposed, true)
})

// Value: protects=OwnedNodeTestRun's terminal placement fallback (falling back to editor-area `ViewColumn.One` instead of opening the bottom panel when `prepareOutputTerminalPlace` throws while presentation is injected, and omitting `location` only when no presentation is injected); fails_when=a reservation refusal drops `location` and reopens the bottom panel, or post-reservation failure skips `release()`; no_claim=Vitest/Bun process execution
test('openNodeTestOutputTerminal falls back to ViewColumn.One on reservation refusal and releases empty group on finalize failure', async () => {
  // Arrange: reservation refusal with presentation injected
  const { editor, created } = createFakeEditor()
  const fallbackErrors: unknown[] = []
  const signal = new AbortController().signal

  // Act
  const fallback = await openNodeTestOutputTerminal({
    signal,
    createTerminal: (location) =>
      new NodeTestOutputTerminal('12345678-test', editor, undefined, location),
    preparePlace: async () => {
      throw new Error(
        'Focus this Codebook window before preparing its output terminal group.',
      )
    },
    fallbackViewColumn: 1,
    onPlacementFallback: (error) => {
      fallbackErrors.push(error)
    },
  })

  // Assert: opened in editor area ViewColumn.One (never bottom panel)
  assert.equal(fallbackErrors.length, 1)
  assert.deepEqual(created[0]!.location, { viewColumn: 1, preserveFocus: true })
  assert.equal(created[0]!.isTransient, true)
  fallback.terminal.dispose()
  await fallback.release()

  // Arrange: no presentation injected (plain-Node test path)
  const { editor: plainEditor, created: plainCreated } = createFakeEditor()
  const plain = await openNodeTestOutputTerminal({
    signal,
    createTerminal: (location) =>
      new NodeTestOutputTerminal(
        '87654321-test',
        plainEditor,
        undefined,
        location,
      ),
    onPlacementFallback: () => undefined,
  })
  assert.equal(plainCreated[0]!.location, undefined)
  assert.equal(plainCreated[0]!.isTransient, undefined)
  plain.terminal.dispose()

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
      fallbackViewColumn: 1,
      onPlacementFallback: () => undefined,
    }),
    /lock rejected/,
  )
  assert.equal(releasedOnFail, true)
  assert.equal(failCreated[0]!.disposed, true)
})

// Value: protects=OwnedNodeServerRun writing only post-hold masked output to its left-column terminal (a learner secret split across two chunks never appears unmasked), benign manual terminal close journaling `node-server.output-surface-closed`, and disposal + group release on stop; fails_when=a split-chunk secret appears unmasked in the terminal, user terminal close fails the server run, or stop leaves the terminal open without releasing its reserved group; no_claim=real HTTP server or native editor host
test('OwnedNodeServerRun streams only masked post-hold output (including split-chunk secrets) into its left editor terminal and handles user close cleanly', async () => {
  // Arrange
  const { editor, created } = createFakeEditor()
  let releaseCalled = false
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
      release: async (): Promise<void> => {
        releaseCalled = true
      },
    }),
    outputTerminalEditor: editor,
  })
  const phrase = 'maple-forest-river-stone'

  // Act: prepare, start sign-in, emit secret split across two stdout chunks during hold, settle responses
  await harness.run.prepare()
  await harness.emitOutput('Server listening on :4100\n')
  await harness.run.sendRequest('key-1', { secret: phrase })
  await harness.emitOutput('login echo maple-forest-')
  await harness.emitOutput('river-stone done\n')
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
  await harness.run.stop()

  // Assert
  const terminalText = created[0]!.chunks.join('')
  assert.equal(created.length, 1)
  assert.equal(created[0]!.name, 'Codebook · Server output abcd1234')
  assert.deepEqual(created[0]!.location, { viewColumn: 1, preserveFocus: true })
  assert.equal(created[0]!.isTransient, true)
  assert.equal(terminalText.includes('Server listening on :4100\r\n'), true)
  assert.equal(terminalText.includes('login echo '), true)
  assert.equal(terminalText.includes(' done\r\n'), true)
  assert.equal(terminalText.includes('maple-forest-river-stone'), false)
  assert.equal(terminalText.includes('session-cookie-alpha-beta'), false)
  assert.equal(terminalText.includes('after-manual-close'), false)
  assert.equal(created[0]!.disposed, true)
  assert.equal(releaseCalled, true)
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
})

// Value: protects=OwnedNodeServerRun dropping held output on sign-in stop/abort without leaking it to the left-column terminal; fails_when=output emitted during a sign-in hold that aborts before headers settle ever reaches the editor terminal; no_claim=real HTTP transport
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
  assert.equal(
    terminalText.includes('rotated-cookie-during-hold-never-released'),
    false,
  )
  assert.equal(created[0]!.disposed, true)
})

// Value: protects=OwnedNodeScriptRun streaming output to its left editor terminal on success, treating user dismissal cleanly, and continuing cleanly when terminal placement fails (journaling `node-server.output-surface-unavailable`); fails_when=script output never reaches the terminal, or a terminal reservation refusal aborts script execution; no_claim=real Node script process execution
test('OwnedNodeScriptRun streams output into its left editor terminal and degrades cleanly when placement is unavailable', async () => {
  // Arrange: happy path with left editor terminal
  const { editor: okEditor, created: okCreated } = createFakeEditor()
  let okReleased = false
  const okHarness = createScriptHarness({
    runId: 'ab123456-script-run',
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async (): Promise<void> => {
        okReleased = true
      },
    }),
    outputTerminalEditor: okEditor,
  })

  // Act
  await okHarness.run.prepare()
  okHarness.emitOutput('step 1 done\n')
  okHarness.exits({ exitCode: 0, signal: null })
  await settle(6)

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

  // Arrange: placement refused -> must journal unavailable and still execute cleanly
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
  await failHarness.run.stop()

  // Assert
  assert.equal(
    failHarness.events.some(
      (event) => event.type === 'node-server.output-surface-unavailable',
    ),
    true,
  )
})
