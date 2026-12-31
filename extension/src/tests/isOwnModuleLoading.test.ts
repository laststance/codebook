import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Protocol } from 'devtools-protocol'

import { isOwnModuleLoading } from '../utils/isOwnModuleLoading'
import { placedTextOf } from '../utils/placedText'
import { turbopackChunkOf } from '../utils/turbopackModuleAt'

import { madeTurbopackChunk, placeOf } from './utils/madeTurbopackChunk'

/** One script with three modules: the stop's file for the server's code, the same file for the HTML, and a file that calls it. */
const { scriptText: SCRIPT } = madeTurbopackChunk([
  {
    name: '[project]/lib/tables.ts [app-rsc] (ecmascript)',
    code: 'const sizes = 1\nfunction roomOf() { const room = 2 }',
  },
  {
    name: '[project]/lib/tables.ts [app-ssr] (ecmascript)',
    code: 'const sizes = 1',
  },
  {
    name: '[project]/lib/other.ts [app-rsc] (ecmascript)',
    code: 'const other = roomOf()',
  },
])
const read = turbopackChunkOf(SCRIPT)
assert.ok(read.kind === 'chunk')
/** The stop's file in the layer of the server's code. */
const TABLES = {
  scriptId: 'chunk',
  script: placedTextOf(SCRIPT),
  range: read.chunk.modules[0]!.range,
}

type Frame = {
  functionName: string
  at?: [string, string?]
  /** The script, for a frame at a place of the chunk that stands in another one. */
  script?: string
}
const LOADER: Frame = { functionName: 'instantiateModule' }

/** A frame at the words of the script, or in one of Turbopack's own. */
const placed = ({ functionName, at, script }: Frame) => ({
  functionName,
  scriptId: script ?? (at ? 'chunk' : 'runtime'),
  lineNumber: at ? placeOf(SCRIPT, ...at).line : 10,
  columnNumber: at ? placeOf(SCRIPT, ...at).column : 0,
})
/** A pause with the frames that stand, and those that led there across an `await` or a timer. */
const pauseWith = (
  standing: readonly Frame[],
  before: readonly Frame[] = [],
  description = 'await',
): Pick<Protocol.Debugger.PausedEvent, 'callFrames' | 'asyncStackTrace'> => ({
  callFrames: standing.map((frame, index) => {
    const { functionName, ...location } = placed(frame)
    return {
      callFrameId: String(index),
      functionName,
      location,
      url: '',
      scopeChain: [],
      this: { type: 'undefined' },
    }
  }),
  ...(before.length > 0 && {
    asyncStackTrace: {
      description,
      callFrames: before.map((frame) => ({ ...placed(frame), url: '' })),
    },
  }),
})

// Value: protects=a line that runs once as its own file is loaded is told from every other run of it; fails_when=the loader anywhere in the stack is enough, so a call from another file, a timer or a callback counts, or the frames of one version of Next are not known; seam=frames measured with Next 15.5.9, 16.2.12 and 16.5.3
test('only the first run of the stop’s own file counts as its loading', () => {
  // Arrange
  const top: Frame = { functionName: 'module evaluation', at: ['const sizes'] }
  const pauses = {
    'a line at the top, Next 16': pauseWith([top, LOADER]),
    'a line at the top, Next 15': pauseWith([
      { ...top, functionName: '__TURBOPACK__module__evaluation__' },
      LOADER,
    ]),
    'a line at the top, Next 16.2 to 16.4': pauseWith([
      top,
      { functionName: '' },
      { functionName: 'runWithHooks' },
      { functionName: 'instantiateModuleShared' },
      LOADER,
    ]),
    'a function the file calls itself': pauseWith([
      { functionName: 'roomOf', at: ['const room'] },
      top,
      LOADER,
    ]),
    'a file that waits for another one first': pauseWith(
      [{ functionName: '', at: ['const sizes'] }],
      [{ functionName: 'asyncModule' }, top, LOADER],
    ),
    'a function that another file calls as it is loaded': pauseWith([
      { functionName: 'roomOf', at: ['const room'] },
      { functionName: 'module evaluation', at: ['const other'] },
      LOADER,
    ]),
    'a function that another file calls, Next 16.2 to 16.4': pauseWith([
      { functionName: 'roomOf', at: ['const room'] },
      { functionName: 'module evaluation', at: ['const other'] },
      { functionName: '' },
      { functionName: 'runWithHooks' },
      { functionName: 'instantiateModuleShared' },
      LOADER,
    ]),
    // This file loads the other one, which calls back into it before it is done.
    'a function that a file calls which this one loads': pauseWith([
      { functionName: 'roomOf', at: ['const room'] },
      { functionName: 'module evaluation', at: ['const other'] },
      LOADER,
      top,
      LOADER,
    ]),
    'a file at the same place of another script': pauseWith([
      { functionName: 'roomOf', at: ['const room'] },
      { ...top, script: 'other chunk' },
      LOADER,
    ]),
    'a timer that the file started': pauseWith(
      [{ functionName: 'roomOf', at: ['const room'] }],
      [{ functionName: 'setInterval', script: 'timers' }, top, LOADER],
      'Timeout',
    ),
    'a timer that a file started which had waited for another one': {
      ...pauseWith([{ functionName: 'roomOf', at: ['const room'] }]),
      asyncStackTrace: {
        description: 'Timeout',
        callFrames: [],
        parent: pauseWith([], [{ functionName: 'asyncModule' }, top, LOADER])
          .asyncStackTrace,
      },
    },
    'a callback that the file left behind an await': pauseWith(
      [{ functionName: '', at: ['const room'] }],
      [{ functionName: 'roomOf', at: ['const room'] }, top, LOADER],
    ),
    'the same file for the HTML': pauseWith([
      { functionName: 'roomOf', at: ['const room'] },
      { functionName: 'module evaluation', at: ['const sizes', '[app-ssr]'] },
      LOADER,
    ]),
    'a drawing of the page': pauseWith([
      { functionName: 'roomOf', at: ['const room'] },
      { functionName: 'renderFunctionComponent' },
    ]),
  }

  // Act
  const counted = Object.entries(pauses)
    .filter(([, pause]) => isOwnModuleLoading(TABLES, pause))
    .map(([name]) => name)

  // Assert
  assert.deepEqual(counted, [
    'a line at the top, Next 16',
    'a line at the top, Next 15',
    'a line at the top, Next 16.2 to 16.4',
    'a function the file calls itself',
    'a file that waits for another one first',
  ])
})
