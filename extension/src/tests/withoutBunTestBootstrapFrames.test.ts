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
  const recorded = withoutBunTestBootstrapFrames(stack, 'bun-test', BOOTSTRAP)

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
  const recorded = withoutBunTestBootstrapFrames(stack, 'bun-test', BOOTSTRAP)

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

// Value: protects=the replay's Call Stack of a stop that the test reaches after another timer's callback settled the promise it waits for: the async context that callback runs in shows as a frame of the runtime's own files below the bootstrap's, and is left out with it, and an async part whose frames are all left out loses its label; fails_when=Codebook's wrapping leaves a run frame of node_internals/async_hooks, or two labels in a row, in the replay; no_claim=which frames Bun shows (the headless debugger runs of Cycle 0157).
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
      frameOf(5, '<anonymous>', '/repo/test/slug.test.ts'),
      // Bun drops the frame of the bootstrap's tail call, so the context's frame stands above the next one.
      frameOf(6, 'run', '<node_internals>/async_hooks'),
      frameOf(7, 'runFlagged', BOOTSTRAP),
      frameOf(8, 'run', '<node_internals>/async_hooks'),
      labelOf(9),
      frameOf(10, 'setInterval'),
    ],
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(stack, 'bun-test', BOOTSTRAP)

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id, name }) => `${id} ${name}`),
    ['1 slugify', '4 async', '5 <anonymous>', '9 async', '10 setInterval'],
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
  const recorded = withoutBunTestBootstrapFrames(stack, 'bun-test', BOOTSTRAP)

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
  const recorded = withoutBunTestBootstrapFrames(stack, 'bun-test', BOOTSTRAP)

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
  const firstStop = withoutBunTestBootstrapFrames(stack, 'bun-test', bootstrap)
  const secondStop = withoutBunTestBootstrapFrames(stack, 'bun-test', bootstrap)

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
    BOOTSTRAP,
  )
  const unnamedVitest = withoutBunTestBootstrapFrames(
    stack,
    undefined,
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
  const recorded = withoutBunTestBootstrapFrames(stack, 'bun-test', BOOTSTRAP)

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
  const recorded = withoutBunTestBootstrapFrames(stack, 'bun-test', BOOTSTRAP)

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id }) => id),
    [1, 3, 4],
  )
  assert.equal(recorded.totalFrames, 39)
})
