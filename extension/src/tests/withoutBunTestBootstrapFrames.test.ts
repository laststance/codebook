import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { sha256 } from '../runtimeSupport/utils/sha256'
import { captureReplayDebugSnapshot } from '../utils/captureReplayDebugSnapshot'
import { withoutBunTestBootstrapFrames } from '../utils/withoutBunTestBootstrapFrames'

import { removeTestFolder } from './utils/removeTestFolder'

/** The bootstrap as the launch names it. */
const BOOTSTRAP = '/ext/dist/bunTestBootstrap.js'

/**
 * A frame of a paused stack as the debugger answers it.
 * @param id - The frame's id.
 * @param name - The function's name.
 * @param path - The file it runs in; none for a frame of the runtime's own.
 * @returns The frame.
 */
function frameOf(
  id: number,
  name: string,
  path?: string,
): DebugProtocol.StackFrame {
  return {
    id,
    name,
    line: 3,
    column: 3,
    ...(path === undefined ? {} : { source: { path } }),
  }
}

// Value: protects=the replay's Call Stack of a Bun stop that the test reached through its own timer shows the test's frames and none of Codebook's: the bootstrap's frames are left out wherever they stand, every other frame stays in order, a frame without a file included, and the total counts the frames left; fails_when=the replay records runTimerCallback of bunTestBootstrap.js between the test's frames, or drops a frame of the test or the runtime; no_claim=the editor's live Call Stack, where skipFiles greys them out (bunTestAttachOptions.test.ts).
test('a paused Bun stack is recorded without the test bootstrap’s frames, and its total without their count', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, '<anonymous>', '/repo/test/slug.test.ts'),
      frameOf(3, 'Timeout.runTimerCallback', BOOTSTRAP),
      { ...frameOf(4, 'async'), presentationHint: 'label' },
      frameOf(5, 'setTimeout'),
      frameOf(6, 'apply', BOOTSTRAP),
      frameOf(7, '<anonymous>', '/repo/test/slug.test.ts'),
    ],
    totalFrames: 9,
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id }) => id),
    [1, 2, 4, 5, 7],
  )
  assert.equal(recorded.totalFrames, 7)
})

// Value: protects=the replay's Call Stack of a Bun stop that the test reached through its own timer shows no frame that only Codebook's wrapping makes (OCR delegate 3, finding 10): Bun shows the proxy of a replaced timer function, and the async context a callback runs in, as one frame without a source right below the bootstrap's, and that one is left out with it, while the label of an async part, and an engine frame below a frame of the test's, stay; fails_when=a nameless frame per timer stays in the replay and pushes the test's own frames past the eight kept, or the rule drops the engine's setTimeout or a label; no_claim=which frames Bun shows (the headless debugger runs of Cycle 0157).
test('the engine’s frame right below a frame of the test bootstrap is left out of a paused Bun stack with it', () => {
  // Arrange
  const asyncLabel: DebugProtocol.StackFrame = {
    ...frameOf(4, 'async'),
    presentationHint: 'label',
  }
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, '<anonymous>', '/repo/test/slug.test.ts'),
      frameOf(3, 'Timeout.runTimerCallback', BOOTSTRAP),
      asyncLabel,
      frameOf(5, 'setTimeout'),
      frameOf(6, 'apply', BOOTSTRAP),
      frameOf(7, '<anonymous>'),
      frameOf(8, 'Promise'),
      frameOf(9, 'sleep', '/repo/test/slug.test.ts'),
    ],
    totalFrames: 9,
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id, name }) => `${id} ${name}`),
    [
      '1 slugify',
      '2 <anonymous>',
      '4 async',
      '5 setTimeout',
      '8 Promise',
      '9 sleep',
    ],
  )
  assert.equal(recorded.totalFrames, 6)
})

// Value: protects=the replay's Call Stack of a stop whose async parts pass through a callback that the bootstrap ran in its async context: that context shows, in an async part, as the runtime's run of node_internals/async_hooks right below the bootstrap's runCallback, and is left out with the bootstrap's frames, and an async part whose frames are all left out loses its label; fails_when=Codebook's wrapping leaves a run frame of node_internals/async_hooks, or two labels in a row, in the replay; why_changed=Cycle 0157 /gstack-ship pass 2 (C2): the async part is the one js-debug 1.140.1 answered on Bun 1.4.5 for the current bootstrap, whose context frame stands right below its runCallback (an async part shows no bound function's frame), in place of a frame of the learner's above it, which the filter now keeps; seam=none; no_claim=a stack of another Bun or js-debug.
test('the async context’s frame and an emptied async part’s label are left out of a paused Bun stack with the bootstrap’s', () => {
  // Arrange
  const labelOf = (id: number): DebugProtocol.StackFrame => ({
    ...frameOf(id, 'async'),
    presentationHint: 'label',
  })
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      labelOf(2),
      frameOf(3, 'runTimerCallback', BOOTSTRAP),
      labelOf(4),
      frameOf(5, 'setTimeout'),
      frameOf(6, '<anonymous>', BOOTSTRAP),
      frameOf(7, '<anonymous>'),
      frameOf(8, 'pollTheQueue', '/repo/test/slug.test.ts'),
      frameOf(9, 'runCallback', BOOTSTRAP),
      frameOf(10, 'run', '<node_internals>/async_hooks'),
      frameOf(11, 'runAs', BOOTSTRAP),
      frameOf(12, 'runMarked', BOOTSTRAP),
      frameOf(13, 'runTimerCallback', BOOTSTRAP),
      labelOf(14),
      frameOf(15, 'setInterval'),
    ],
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id, name }) => `${id} ${name}`),
    [
      '1 slugify',
      '4 async',
      '5 setTimeout',
      '8 pollTheQueue',
      '14 async',
      '15 setInterval',
    ],
  )
})

// Value: protects=the frame filter's rules act only beside the test bootstrap's frames: a Bun stop's stack that holds none of them (a stop the test reaches without its own timer) keeps its runtime and engine frames, its label and its total;
// fails_when=runtime or engine frames, or a label, are left out on their own, not only beside the bootstrap's, so a Bun replay loses frames of the test's;
// why_new=every other stack in these tests holds a frame of the bootstrap, and none shows a frame of the runtime's own files kept; seam=none;
// no_claim=a Vitest stop's stack, which the filter returns as the debugger answered it (the test below).
test('a paused Bun stack without the test bootstrap’s frames is recorded unchanged', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, 'emit', '<node_internals>/events'),
      frameOf(3, 'listOnTimeout'),
      { ...frameOf(4, 'async'), presentationHint: 'label' },
      frameOf(5, 'processTimers', '<node_internals>/internal/timers'),
      frameOf(6, '<anonymous>', '/repo/test/slug.test.ts'),
    ],
    totalFrames: 9,
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    {
      ids: recorded.stackFrames.map(({ id }) => id),
      totalFrames: recorded.totalFrames,
    },
    { ids: [1, 2, 3, 4, 5, 6], totalFrames: 9 },
  )
})

// Value: protects=a stack that names no total keeps naming none, so the snapshot's check for frames it did not record compares what the debugger answered; fails_when=a missing total becomes 0 or NaN, and a whole stack reads as cut; no_claim=the check itself (the test below).
test('a paused Bun stack that names no total is recorded without one', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, 'Timeout.runTimerCallback', BOOTSTRAP),
    ],
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(recorded, {
    stackFrames: [frameOf(1, 'slugify', '/repo/src/slug.ts')],
  })
})

// Value: protects=the replay of a Bun stop says that its call stack is cut only when frames of the test's are missing from it: eight of them with two of the test bootstrap's between are saved whole, and a total that names two more reads as cut; fails_when=the bootstrap's frames stay in the total, so a whole stack reads "Call stack is truncated.", or the limitation is lost for a stack that the debugger says goes on; no_claim=how many frames the run asks the debugger for (ownedNodeTestRunBun.test.ts).
test('a Bun stack that only the test bootstrap’s frames make longer than a replay keeps is not recorded as truncated', async () => {
  // Arrange
  const sourceText = 'export const slugify = (title: string) => title'
  const stackFrames = [
    frameOf(1, 'slugify', '/repo/src/slug.ts'),
    frameOf(2, 'runTimerCallback', BOOTSTRAP),
    frameOf(3, 'own timer 1', '/repo/test/slug.test.ts'),
    frameOf(4, 'runTimerCallback', BOOTSTRAP),
    frameOf(5, 'own timer 2', '/repo/test/slug.test.ts'),
    frameOf(6, 'caller 1', '/repo/test/slug.test.ts'),
    frameOf(7, 'caller 2', '/repo/test/slug.test.ts'),
    frameOf(8, 'caller 3', '/repo/test/slug.test.ts'),
    frameOf(9, 'caller 4', '/repo/test/slug.test.ts'),
    frameOf(10, 'caller 5', '/repo/test/slug.test.ts'),
  ]
  const capture = (totalFrames: number) =>
    captureReplayDebugSnapshot({
      stack: withoutBunTestBootstrapFrames(
        { stackFrames, totalFrames },
        'bun-test',
        32,
        BOOTSTRAP,
      ),
      verifiedSource: {
        name: 'src/slug.ts',
        text: sourceText,
        hash: sha256(sourceText),
        line: 1,
      },
      request: async () => ({ scopes: [] }),
      assertCurrent: () => undefined,
      limits: { timeoutMs: 5_000, maxFrames: 8, maxVariables: 8, maxDepth: 1 },
    })

  // Act
  const whole = await capture(10)
  const cut = await capture(12)

  // Assert
  assert.deepEqual([whole.frames.length, whole.limitations], [8, []])
  assert.deepEqual(
    [cut.frames.length, cut.limitations],
    [8, ['Call stack is truncated.']],
  )
})

// Value: protects=the bootstrap's frames are left out also when the debugger names the bootstrap by its real path while the extension was found through a symbolic link (an extensions folder kept elsewhere), as Bun 1.4.5 names a preloaded file reached through a linked folder; fails_when=the two spellings of one file count as two files, so Codebook's frames reach the replay; no_claim=letter case, which the filter ignores on macOS and Windows only, unchecked here.
test('a frame that names the test bootstrap by its real path is left out when the extension is reached through a link', async (t) => {
  // Arrange
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-bootstrap-frames-')),
  )
  t.after(() => removeTestFolder(folder))
  await mkdir(join(folder, 'real'))
  await writeFile(join(folder, 'real', 'bunTestBootstrap.js'), '')
  await symlink(join(folder, 'real'), join(folder, 'linked'))

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    {
      stackFrames: [
        frameOf(1, 'slugify', '/repo/src/slug.ts'),
        frameOf(
          2,
          'Timeout.runTimerCallback',
          join(folder, 'real', 'bunTestBootstrap.js'),
        ),
      ],
      totalFrames: 2,
    },
    'bun-test',
    32,
    join(folder, 'linked', 'bunTestBootstrap.js'),
  )

  // Assert
  assert.deepEqual(recorded, {
    stackFrames: [frameOf(1, 'slugify', '/repo/src/slug.ts')],
    totalFrames: 1,
  })
})

// Value: protects=the extension host while a Bun stop is captured: the filter reads no file for the frames of the stack, and reads the bootstrap's real path once, at the first stop, not at each (Cycle 0157 /gstack-ship pass 1, F4-H); fails_when=a frame's path, or its neighbours', is resolved with a synchronous real-path read, which blocks the host, cancellation included, while the file system holding a frame's file does not answer; why_new=a 32-frame recursive stack in one file made 95 real-path reads; seam=none (the native realpath is counted, not replaced); no_claim=how long the one read of the bootstrap's own path takes.
test('a paused Bun stack is filtered without a file read per frame, and the test bootstrap’s real path is read only at the first stop', async (context) => {
  // Arrange
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-bootstrap-reads-')),
  )
  context.after(() => removeTestFolder(folder))
  const bootstrap = join(folder, 'bunTestBootstrap.js')
  await writeFile(bootstrap, '')
  const recursion = Array.from({ length: 30 }, (_, index) =>
    frameOf(index + 1, 'walk', '/repo/src/tree.ts'),
  )
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      ...recursion,
      frameOf(31, 'runTimerCallback', bootstrap),
      frameOf(32, '<anonymous>', '/repo/test/tree.test.ts'),
    ],
    totalFrames: 32,
  }
  const realPathReads = context.mock.method(fs.realpathSync, 'native')

  // Act
  const firstStop = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    bootstrap,
  )
  const secondStop = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    bootstrap,
  )

  // Assert
  assert.deepEqual(
    realPathReads.mock.calls.map((call) => call.arguments[0]),
    [bootstrap],
  )
  assert.deepEqual([firstStop.totalFrames, secondStop.totalFrames], [31, 31])
})

// Value: protects=a Vitest stop's stack, which holds no frame of the Bun test bootstrap, is recorded as the debugger answered it, and capturing it reads no file (Cycle 0157 /gstack-ship pass 1, F4-H), whether the plan names Vitest or not; fails_when=a Vitest stop's stack passes through the Bun frame rules, or its capture resolves a path, which can block the extension host on a slow file system; why_new=the filter ran for every node-test stop, Vitest's included; seam=none (the native realpath is counted, not replaced); no_claim=the capture's other reads, such as the cited source's bytes.
test('a Vitest stop’s stack is recorded as the debugger answered it, without a file read', (context) => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, 'emit', '<node_internals>/events'),
      frameOf(3, 'listOnTimeout'),
      { ...frameOf(4, 'async'), presentationHint: 'label' },
      frameOf(5, 'processTimers', '<node_internals>/internal/timers'),
      frameOf(6, '<anonymous>', '/repo/test/slug.test.ts'),
    ],
    totalFrames: 9,
  }
  const realPathReads = context.mock.method(fs.realpathSync, 'native')

  // Act
  const namedVitest = withoutBunTestBootstrapFrames(
    stack,
    'vitest-node',
    32,
    BOOTSTRAP,
  )
  const unnamedVitest = withoutBunTestBootstrapFrames(
    stack,
    undefined,
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.equal(realPathReads.mock.callCount(), 0)
  assert.equal(namedVitest, stack)
  assert.equal(unnamedVitest, stack)
})

// Value: protects=the replay's Call Stack of a Bun stop shows no async part without a caller: the label of an async part whose only frames were the bootstrap's goes with them also when that part ends the stack (Cycle 0157 /gstack-ship pass 1, F4-J); fails_when=the replay keeps a last label with nothing below it once the bootstrap's callback frame is left out; why_new=the label rule looked only at the next frame kept, so a label at the stack's end stayed; seam=none; no_claim=which stacks Bun answers (the headless debugger runs of Cycle 0157).
test('the label of a last async part that held only the test bootstrap’s frames is left out of a paused Bun stack with them', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      { ...frameOf(2, 'async'), presentationHint: 'label' },
      frameOf(3, 'runTimerCallback', BOOTSTRAP),
    ],
    totalFrames: 3,
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(recorded, {
    stackFrames: [frameOf(1, 'slugify', '/repo/src/slug.ts')],
    totalFrames: 1,
  })
})

// Value: protects=a Bun stack cut at the levels the run asks for keeps the label it ends in, whose frames the debugger was not asked for: the filter leaves out a label only when it left out the frames after it; fails_when=dropping emptied async parts' labels also drops a label that ends a cut stack, so the replay loses where the next async part begins; why_new=the label rule now looks at the whole part after a label (F4-J); seam=none; no_claim=how many levels the run asks for (ownedNodeTestRunBun.test.ts).
test('the label that ends a paused Bun stack cut before its async part’s frames stays when the bootstrap’s frames are left out', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, 'runTimerCallback', BOOTSTRAP),
      frameOf(3, '<anonymous>', '/repo/test/slug.test.ts'),
      { ...frameOf(4, 'async'), presentationHint: 'label' },
    ],
    totalFrames: 40,
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id }) => id),
    [1, 3, 4],
  )
  assert.equal(recorded.totalFrames, 39)
})

// Value: protects=the replay of a Bun stop whose stack the debugger answered cut right after a frame of the test bootstrap keeps the label of the async part that frame begins, and counts the frames that part still has: the cut stack is recorded as the whole one is, up to the cut (Cycle 0157 /gstack-ship pass 2, C1); fails_when=the label goes with the bootstrap's frame although frames of the test follow it unfetched (totalFrames names them), so the replay loses where that async part begins and its total falls below the whole stack's (2 instead of 3); why_new=the label rule judged the last fetched part as whole; seam=none; no_claim=where the run's levels cut a real stack (32 levels, ownedNodeTestRunBun.test.ts).
test('a Bun stack cut right after the test bootstrap’s frame keeps the label of the async part that goes on past it', () => {
  // Arrange
  const stackFrames: DebugProtocol.StackFrame[] = [
    frameOf(1, 'slugify', '/repo/src/slug.ts'),
    { ...frameOf(2, 'async'), presentationHint: 'label' },
    frameOf(3, 'runTimerCallback', BOOTSTRAP),
    frameOf(4, 'caller', '/repo/test/slug.test.ts'),
  ]

  // Act
  const cutAfterTheBootstrap = withoutBunTestBootstrapFrames(
    { stackFrames: stackFrames.slice(0, 3), totalFrames: 4 },
    'bun-test',
    32,
    BOOTSTRAP,
  )
  const whole = withoutBunTestBootstrapFrames(
    { stackFrames, totalFrames: 4 },
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    {
      ids: cutAfterTheBootstrap.stackFrames.map(({ id }) => id),
      totalFrames: cutAfterTheBootstrap.totalFrames,
    },
    { ids: [1, 2], totalFrames: 3 },
  )
  assert.deepEqual(
    {
      ids: whole.stackFrames.map(({ id }) => id),
      totalFrames: whole.totalFrames,
    },
    { ids: [1, 2, 4], totalFrames: 3 },
  )
})

// Value: protects=the replay's Call Stack of a Bun stop that the test's own timer reached through an EventEmitter's bound emit keeps that emit, a frame of the runtime's node_internals/events, right above the test bootstrap's frame that ran it, so the replay shows how the listener was reached (Cycle 0157 /gstack-ship pass 2, C2); fails_when=every frame of the runtime's files beside a frame of the bootstrap is left out, so the listener reads as called by nothing; why_new=the filter left out any runtime frame next to the bootstrap's; seam=none; no_claim=that js-debug names node:events by a path: in the pass 2 probe (js-debug 1.140.1, Bun 1.4.5) it named emit without one, Bun having loaded the module before the debugger attached (the next test holds runtime frames the probe saw named).
test('the emit of the learner’s EventEmitter that the test bootstrap ran stays in a paused Bun stack', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'touch', '/repo/src/lib.ts'),
      frameOf(2, 'ownListener', '/repo/test/bus.test.ts'),
      frameOf(3, 'emit', '<node_internals>/events'),
      frameOf(4, 'runTimerCallback', BOOTSTRAP),
      { ...frameOf(5, 'async'), presentationHint: 'label' },
      frameOf(6, 'setTimeout'),
      frameOf(7, '<anonymous>', BOOTSTRAP),
      frameOf(8, '<anonymous>'),
      frameOf(9, '<anonymous>', '/repo/test/bus.test.ts'),
    ],
    totalFrames: 9,
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id, name }) => `${id} ${name}`),
    [
      '1 touch',
      '2 ownListener',
      '3 emit',
      '5 async',
      '6 setTimeout',
      '9 <anonymous>',
    ],
  )
  assert.equal(recorded.totalFrames, 6)
})

// Value: protects=the replay's Call Stack of a Bun stop keeps the runtime's frames that the learner's own timer callbacks ran, as js-debug 1.140.1 answered them on Bun 1.4.5 for the current bootstrap (Cycle 0157 /gstack-ship pass 2 probe, C2): the function AsyncResource.bind made, right above the test bootstrap's frame in the paused part, and the learner's own AsyncLocalStorage run, right above it in an async part, though that run has the name and the file of the bootstrap's own async context; fails_when=a frame of node_internals/async_hooks next to a frame of the bootstrap is left out wherever it stands, or by its name and file alone, so the replay hides the learner's AsyncResource or store; why_new=the filter left out every runtime frame next to the bootstrap's; seam=none; no_claim=the frames of another Bun or js-debug.
test('the learner’s AsyncResource and AsyncLocalStorage frames that ran its timer callbacks stay in a paused Bun stack', () => {
  // Arrange
  const labelOf = (id: number): DebugProtocol.StackFrame => ({
    ...frameOf(id, 'async'),
    presentationHint: 'label',
  })
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'touch', '/repo/src/lib.ts'),
      frameOf(2, 'Timeout.boundToResource', '/repo/test/store.test.ts'),
      frameOf(
        3,
        'AsyncResource.runInAsyncScope',
        '<node_internals>/async_hooks',
      ),
      frameOf(4, '<anonymous>', '<node_internals>/async_hooks'),
      frameOf(5, 'Timeout.runTimerCallback', BOOTSTRAP),
      labelOf(6),
      frameOf(7, 'setTimeout'),
      frameOf(8, '<anonymous>', BOOTSTRAP),
      frameOf(9, '<anonymous>'),
      frameOf(10, 'Promise'),
      frameOf(11, '<anonymous>', '/repo/test/store.test.ts'),
      labelOf(12),
      frameOf(13, 'afterStore', '/repo/test/store.test.ts'),
      frameOf(14, 'runTimerCallback', BOOTSTRAP),
      labelOf(15),
      frameOf(16, 'setTimeout'),
      frameOf(17, '<anonymous>', BOOTSTRAP),
      frameOf(18, '<anonymous>'),
      frameOf(19, 'inStoreThenTimer', '/repo/test/store.test.ts'),
      frameOf(20, 'run', '<node_internals>/async_hooks'),
      frameOf(21, 'runTimerCallback', BOOTSTRAP),
    ],
    totalFrames: 46,
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id, name }) => `${id} ${name}`),
    [
      '1 touch',
      '2 Timeout.boundToResource',
      '3 AsyncResource.runInAsyncScope',
      '4 <anonymous>',
      '6 async',
      '7 setTimeout',
      '10 Promise',
      '11 <anonymous>',
      '12 async',
      '13 afterStore',
      '15 async',
      '16 setTimeout',
      '19 inStoreThenTimer',
      '20 run',
    ],
  )
  assert.equal(recorded.totalFrames, 39)
})

// Value: protects=the replay's Call Stack of a Bun stop in a callback that the test bootstrap runs in its async context shows none of that context's frames, as js-debug 1.140.1 answered them on Bun 1.4.5 for the current bootstrap (Cycle 0157 /gstack-ship pass 2 probe, C2): the runtime's AsyncLocalStorage.run right below the bootstrap's runCallback, and the nameless frame of the bound function that calls it, go with the bootstrap's frames; fails_when=the bound function's nameless frame stays between the test's callback and the async part's label, a frame that only Codebook's wrapping makes; why_new=the probe showed that frame in every such stack, and the filter kept it; seam=none; no_claim=a stop that the run captures in that context (the test's own callback inside another timer's work, run through the same function): the probe paused in other timers' work, whose pause the run does not capture.
test('the async context that the test bootstrap runs a callback in leaves no frame in a paused Bun stack', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'touch', '/repo/src/lib.ts'),
      frameOf(2, 'Timeout.pollTheQueue', '/repo/test/queue.test.ts'),
      frameOf(3, 'Timeout.runCallback', BOOTSTRAP),
      frameOf(4, 'AsyncLocalStorage.run', '<node_internals>/async_hooks'),
      frameOf(5, '<anonymous>'),
      frameOf(6, 'runAs', BOOTSTRAP),
      frameOf(7, 'runMarked', BOOTSTRAP),
      frameOf(8, 'Timeout.runTimerCallback', BOOTSTRAP),
      { ...frameOf(9, 'async'), presentationHint: 'label' },
      frameOf(10, 'setInterval'),
      frameOf(11, '<anonymous>', BOOTSTRAP),
      frameOf(12, '<anonymous>'),
      frameOf(13, 'module code', '/repo/test/queue.test.ts'),
    ],
    totalFrames: 13,
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'bun-test',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id, name }) => `${id} ${name}`),
    [
      '1 touch',
      '2 Timeout.pollTheQueue',
      '9 async',
      '10 setInterval',
      '13 module code',
    ],
  )
  assert.equal(recorded.totalFrames, 5)
})

// Value: protects=the replay's Call Stack of a Bun stop whose stack the debugger answered as a full page (as many frames as the run asked for) without naming a total keeps the label of the last async part, whose frames may go on past the page, and a total above the frames kept, as a larger total makes it, while the same page answered to a request for more frames is whole (Cycle 0157 /gstack-ship pass 3, K1); fails_when=the missing total reads as the stack's end, so the label goes with the test bootstrap's frame after it and no total is returned, although DAP lets more frames follow a full page; why_new=the filter judged a stack cut only by a total above its frames, which DAP lets an answer leave out; seam=none; no_claim=that js-debug leaves the total out (js-debug 1.140.1 names one), or what the next page holds.
test('a paused Bun stack that fills the page the run asked for without a total keeps its last async part’s label and counts frames past the page', () => {
  // Arrange
  const labelOf = (id: number): DebugProtocol.StackFrame => ({
    ...frameOf(id, 'async'),
    presentationHint: 'label',
  })
  // Fourteen async parts that hold only the test bootstrap's frame, ids 3 to 30: with the four frames around them, 32 frames.
  const bootstrapParts = Array.from({ length: 14 }, (_, part) => [
    labelOf(3 + 2 * part),
    frameOf(4 + 2 * part, 'runTimerCallback', BOOTSTRAP),
  ]).flat()
  const page: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, 'runTimerCallback', BOOTSTRAP),
      ...bootstrapParts,
      labelOf(31),
      frameOf(32, 'runTimerCallback', BOOTSTRAP),
    ],
  }

  // Act
  const fullPage = withoutBunTestBootstrapFrames(
    page,
    'bun-test',
    32,
    BOOTSTRAP,
  )
  const shorterThanAsked = withoutBunTestBootstrapFrames(
    page,
    'bun-test',
    33,
    BOOTSTRAP,
  )

  // Assert
  assert.deepEqual(
    {
      ids: fullPage.stackFrames.map(({ id }) => id),
      totalFrames: fullPage.totalFrames,
    },
    { ids: [1, 31], totalFrames: 3 },
  )
  assert.deepEqual(shorterThanAsked, {
    stackFrames: [frameOf(1, 'slugify', '/repo/src/slug.ts')],
  })
})

// Value: protects=the replay of a Bun stop whose debugger answered a full page without a total says "Call stack is truncated.", as an unfiltered page of 32 frames always did (more than the 8 a replay keeps), while the same page answered to a request for more frames does not (Cycle 0157 /gstack-ship pass 3, K1); fails_when=the filter shrinks the frame count of a page that may go on to the frames it keeps, so the replay reads a stack whose unread frames may follow as whole; why_new=the filter kept 1 frame of such a page and returned no total, so the snapshot's rule saw a whole stack; seam=none; no_claim=the levels the run asks for (ownedNodeTestRun.ts passes the NODE_TEST_STACK_LEVELS it asks for).
test('the replay of a paused Bun stack that fills the page the run asked for without a total says its call stack is truncated', async () => {
  // Arrange
  const sourceText = 'export const slugify = (title: string) => title'
  const labelOf = (id: number): DebugProtocol.StackFrame => ({
    ...frameOf(id, 'async'),
    presentationHint: 'label',
  })
  // Fourteen async parts that hold only the test bootstrap's frame, ids 3 to 30: with the four frames around them, 32 frames.
  const bootstrapParts = Array.from({ length: 14 }, (_, part) => [
    labelOf(3 + 2 * part),
    frameOf(4 + 2 * part, 'runTimerCallback', BOOTSTRAP),
  ]).flat()
  const page: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, 'runTimerCallback', BOOTSTRAP),
      ...bootstrapParts,
      labelOf(31),
      frameOf(32, 'runTimerCallback', BOOTSTRAP),
    ],
  }
  const capture = (levels: number) =>
    captureReplayDebugSnapshot({
      stack: withoutBunTestBootstrapFrames(page, 'bun-test', levels, BOOTSTRAP),
      verifiedSource: {
        name: 'src/slug.ts',
        text: sourceText,
        hash: sha256(sourceText),
        line: 1,
      },
      request: async () => ({ scopes: [] }),
      assertCurrent: () => undefined,
      limits: { timeoutMs: 5_000, maxFrames: 8, maxVariables: 8, maxDepth: 1 },
    })

  // Act
  const fullPage = await capture(32)
  const shorterThanAsked = await capture(33)

  // Assert
  assert.deepEqual(
    [fullPage.frames.map(({ name }) => name), fullPage.limitations],
    [['slugify', 'async'], ['Call stack is truncated.']],
  )
  assert.deepEqual(
    [
      shorterThanAsked.frames.map(({ name }) => name),
      shorterThanAsked.limitations,
    ],
    [['slugify'], []],
  )
})

// Value: protects=a Vitest stop's stack that fills the page the run asked for without a total is still recorded as the debugger answered it, with no total made up; fails_when=the full-page rule of Bun stacks also gives a Vitest stack a total, or a copy of it; why_new=the filter now reads the levels the run asked for; seam=none; no_claim=the snapshot's own truncation of such a stack (32 frames, more than the 8 a replay keeps).
test('a Vitest stop’s stack that fills the page the run asked for without a total is recorded as the debugger answered it', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: Array.from({ length: 32 }, (_, index) =>
      frameOf(index + 1, 'walk', '/repo/src/tree.ts'),
    ),
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(
    stack,
    'vitest-node',
    32,
    BOOTSTRAP,
  )

  // Assert
  assert.equal(recorded, stack)
  assert.equal(recorded.totalFrames, undefined)
})
