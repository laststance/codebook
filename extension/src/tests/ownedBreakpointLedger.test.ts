import assert from 'node:assert/strict'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import { OwnedBreakpointLedger } from '../ownedBreakpointLedger'

/** A breakpoint as the editor lists it: `condition` is what a learner can add to one. */
type ListedBreakpoint = {
  id: string
  enabled: boolean
  condition?: string
  hitCondition?: string
}

/** The extension processes of a window that ended and of the one that opened after it. */
const ENDED_WINDOW = 4001
const NEXT_WINDOW = 4002
/** Every process but the next window's has ended. */
const isGone = (pid: number): boolean => pid !== NEXT_WINDOW

/** The workspace's storage, which outlives the window. */
function workspaceStorage(): Pick<vscode.Memento, 'get' | 'update'> {
  const values = new Map<string, unknown>()
  return {
    get: (key: string) => values.get(key),
    update: async (key: string, value: unknown): Promise<void> => {
      values.set(key, value)
    },
  } as Pick<vscode.Memento, 'get' | 'update'>
}

/** The breakpoint list of one window; `restore` is the editor telling the extension of the saved ones, some time after its start. */
function editorWindow(): {
  debug: Parameters<OwnedBreakpointLedger['open']>[1]
  listed: ListedBreakpoint[]
  restore(breakpoints: ListedBreakpoint[]): void
} {
  const listed: ListedBreakpoint[] = []
  const listeners: (() => void)[] = []
  const changed = (): void => {
    for (const listener of listeners) listener()
  }
  return {
    listed,
    debug: {
      breakpoints: listed,
      onDidChangeBreakpoints: (listener: () => void) => {
        listeners.push(listener)
        return { dispose: () => undefined }
      },
      removeBreakpoints: (removed: ListedBreakpoint[]) => {
        for (const { id } of removed)
          listed.splice(
            listed.findIndex((breakpoint) => breakpoint.id === id),
            1,
          )
        changed()
      },
    } as unknown as Parameters<OwnedBreakpointLedger['open']>[1],
    restore: (breakpoints): void => {
      listed.push(...breakpoints)
      changed()
    },
  }
}

// Value: protects=a learner who reloads the window while a run holds a stop finds only their own breakpoints afterwards, and the next run can place its stop; fails_when=the breakpoint of the ended run stays in the list, or one of the learner's goes with it; no_claim=that the editor restores a breakpoint under its former id, which its source says and a run in the QA machine shows
test('after a window ended in the middle of a run, its breakpoint is gone and the learner’s stay', async () => {
  // Arrange
  const storage = workspaceStorage()
  const endedWindow = new OwnedBreakpointLedger(ENDED_WINDOW, isGone)
  endedWindow.open(storage, editorWindow().debug)
  endedWindow.remember([{ id: 'stop' }])
  const nextWindow = editorWindow()

  // Act
  new OwnedBreakpointLedger(NEXT_WINDOW, isGone).open(storage, nextWindow.debug)
  nextWindow.restore([
    { id: 'learner', enabled: true },
    { id: 'stop', enabled: true },
  ])

  // Assert
  assert.deepEqual(nextWindow.listed, [{ id: 'learner', enabled: true }])
})

// Value: protects=a breakpoint that a learner made their own; fails_when=it is removed because Codebook once added it, or because an emptied field hides the filled one
test('a breakpoint of an ended run that the learner gave a hit count stays', async () => {
  // Arrange
  const storage = workspaceStorage()
  const endedWindow = new OwnedBreakpointLedger(ENDED_WINDOW, isGone)
  endedWindow.open(storage, editorWindow().debug)
  endedWindow.remember([{ id: 'stop' }])
  const nextWindow = editorWindow()

  // Act
  new OwnedBreakpointLedger(NEXT_WINDOW, isGone).open(storage, nextWindow.debug)
  nextWindow.restore([
    // The editor keeps the emptied field of a breakpoint that was given a hit count.
    { id: 'stop', enabled: true, condition: '', hitCondition: '5' },
  ])

  // Assert
  assert.deepEqual(nextWindow.listed, [
    { id: 'stop', enabled: true, condition: '', hitCondition: '5' },
  ])
})

// Value: protects=a breakpoint that the learner sets after a run ended well, in a window opened later; fails_when=the id of a removed breakpoint stays noted for good
test('a run that ended well leaves nothing to remove in the next window', async () => {
  // Arrange
  const storage = workspaceStorage()
  const window = new OwnedBreakpointLedger()
  window.open(storage, editorWindow().debug)
  window.remember([{ id: 'first' }, { id: 'second' }])

  // Act
  window.forget([{ id: 'first' }])
  window.forget([{ id: 'second' }])

  // Assert
  assert.equal(window.holds({ id: 'first' }), false)
  assert.deepEqual(storage.get('codebook.ownedBreakpoints'), {})
})

// Value: protects=a run in one window keeps its stop while the learner opens the workspace in another one; fails_when=the noted breakpoint goes although its window still runs, or stays for good once that window ended
test('the breakpoint of a window that still runs stays until that window has ended', async (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setInterval'] })
  const storage = workspaceStorage()
  const runningWindow = new OwnedBreakpointLedger(ENDED_WINDOW, () => false)
  runningWindow.open(storage, editorWindow().debug)
  runningWindow.remember([{ id: 'stop' }])
  const nextWindow = editorWindow()
  let hasEnded = false

  // Act
  const watch = new OwnedBreakpointLedger(NEXT_WINDOW, () => hasEnded).open(
    storage,
    nextWindow.debug,
  )
  nextWindow.restore([{ id: 'stop', enabled: true }])
  context.mock.timers.tick(5_000)
  const listedWhileRunning = [...nextWindow.listed]
  hasEnded = true
  context.mock.timers.tick(1_000)
  watch.dispose()

  // Assert
  assert.deepEqual(listedWhileRunning, [{ id: 'stop', enabled: true }])
  assert.deepEqual(nextWindow.listed, [])
})
