import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RunStopPreviews } from '../studyWorkspace/runStopPreviews'

type Groups = Parameters<RunStopPreviews['noteStop']>[1]

/** Makes a window whose columns are named and show a preview tab of each file. */
function windowOf(columns: Record<string, string[]>): Groups {
  return Object.entries(columns).map(([column, files]) => ({
    column,
    tabs: files.map((file) => ({
      isPreview: true,
      isPinned: false,
      isDirty: false,
      uri: { scheme: 'file', path: file, toString: () => `file://${file}` },
    })),
  })) as unknown as Groups
}

const SYMBOLS = new Map<string, symbol>()

/** Makes the notes of one window over the fake columns of {@link windowOf}. */
function notes(): RunStopPreviews {
  return new RunStopPreviews(
    (tab) => Reflect.get(tab, 'uri'),
    (group) => {
      const column: string = Reflect.get(group, 'column')
      if (!SYMBOLS.has(column)) SYMBOLS.set(column, Symbol(column))
      return SYMBOLS.get(column)
    },
  )
}

/** Lets a session stop in a file that the editor opens as a preview, and go on. */
function stopIn(
  previews: RunStopPreviews,
  file: string,
  before: Groups,
  after: Groups,
  isCodebooks: boolean,
): void {
  previews.noteStop('run', before)
  previews.noteFrame('run', after, (uri) => uri.path === file)
  previews.settleStop('run', isCodebooks)
}

const BEFORE = windowOf({ output: [], source: ['/a.ts'] }),
  IN_DW = windowOf({ output: [], source: ['/a.ts'], third: ['/dw'] }),
  IN_LIB = windowOf({ output: [], source: ['/a.ts'], third: ['/lib'] })

// protects=the column stays beside the replay, with the live file twice in the window.
test('the column the editor added for a stop of the run is the run’s, also at its later stops in it', () => {
  // Arrange
  const previews = notes()

  // Act
  stopIn(previews, '/dw', BEFORE, IN_DW, true)
  const afterFirst = previews.isRunColumn(IN_DW[2]!)
  stopIn(previews, '/lib', IN_DW, IN_LIB, true)

  // Assert
  assert.equal(afterFirst, true)
  assert.equal(previews.isRunColumn(IN_LIB[2]!), true)
})

for (const [next, file, after] of [
  ['the same file', '/dw', IN_DW],
  ['another file in that column', '/lib', IN_LIB],
] as const)
  // protects=a column the learner's own breakpoint opened closes with the replay, because a later stop of the run hit there too.
  test(`a column the learner’s breakpoint opened stays theirs when the run then stops in ${next}`, () => {
    // Arrange
    const previews = notes()

    // Act
    stopIn(previews, '/dw', BEFORE, IN_DW, false)
    stopIn(previews, file, IN_DW, after, true)

    // Assert
    assert.equal(previews.isRunColumn(after[2]!), false)
  })

// protects=a stop nobody ended counts as the run's once the next one does.
test('a stop whose end was never reported is not the run’s', () => {
  // Arrange
  const previews = notes()

  // Act
  previews.noteStop('run', BEFORE)
  previews.noteFrame('run', IN_DW, (uri) => uri.path === '/dw')
  stopIn(previews, '/dw', IN_DW, IN_DW, true)

  // Assert
  assert.equal(previews.isRunColumn(IN_DW[2]!), false)
})
