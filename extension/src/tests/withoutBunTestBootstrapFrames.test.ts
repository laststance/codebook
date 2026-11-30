import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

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
  const recorded = withoutBunTestBootstrapFrames(stack, BOOTSTRAP)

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
  const recorded = withoutBunTestBootstrapFrames(stack, BOOTSTRAP)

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
  const recorded = withoutBunTestBootstrapFrames(stack, BOOTSTRAP)

  // Assert
  assert.deepEqual(
    recorded.stackFrames.map(({ id, name }) => `${id} ${name}`),
    ['1 slugify', '4 async', '5 <anonymous>', '9 async', '10 setInterval'],
  )
})

// Value: protects=a stack that names no total keeps naming none, so the snapshot's check for frames it did not record compares what the debugger answered; fails_when=a missing total becomes 0 or NaN, and a whole stack reads as cut; no_claim=the check itself (captureReplayDebugSnapshot.test.ts).
test('a paused Bun stack that names no total is recorded without one', () => {
  // Arrange
  const stack: DebugProtocol.StackTraceResponse['body'] = {
    stackFrames: [
      frameOf(1, 'slugify', '/repo/src/slug.ts'),
      frameOf(2, 'Timeout.runTimerCallback', BOOTSTRAP),
    ],
  }

  // Act
  const recorded = withoutBunTestBootstrapFrames(stack, BOOTSTRAP)

  // Assert
  assert.deepEqual(recorded, {
    stackFrames: [frameOf(1, 'slugify', '/repo/src/slug.ts')],
  })
})

// Value: protects=the bootstrap's frames are left out also when the debugger names the bootstrap by its real path while the extension was found through a symbolic link (an extensions folder kept elsewhere); fails_when=the two spellings of one file count as two files, so Codebook's frames reach the replay; no_claim=letter case, which canonicalFsPath's own tests cover.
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
    join(folder, 'linked', 'bunTestBootstrap.js'),
  )

  // Assert
  assert.deepEqual(recorded, {
    stackFrames: [frameOf(1, 'slugify', '/repo/src/slug.ts')],
    totalFrames: 1,
  })
})
