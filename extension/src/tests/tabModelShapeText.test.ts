import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Tab } from 'vscode'

import { tabModelShapeText } from '../utils/tabModelShapeText'

/** A terminal's tab input, as the editors export it: no member of it names a resource. */
class FakeTerminalInput {}

/** A text editor's tab input: its resource. */
class FakeTextInput {
  constructor(readonly uri: { toString: () => string }) {}
}

/**
 * Builds a tab as far as {@link tabModelShapeText} reads it, with the flags an editor's rebuild may change.
 * @param label - The tab's label.
 * @param input - The tab's input.
 * @param flags - Its preview and unsaved-change state.
 * @returns The tab.
 * @example tab('bash', new FakeTerminalInput())
 */
function tab(
  label: string,
  input: object,
  flags = { isPreview: false, isDirty: false },
): Tab {
  // The editor's tab has a group and an active flag the shape never reads.
  return { label, input, ...flags } as Tab
}

// Value: protects=a terminal that opened in a group while a lock command runs makes the next whole tab model read as changed, so it is not taken for the lock's report; fails_when=the shape leaves tabs out, so Cursor's rebuild for the learner's terminal reads like a lock's model; no_claim=which change of the editor sent the model
test('a terminal opened in a group reads as a changed tab model', () => {
  // Arrange
  const before = [{ viewColumn: 1, tabs: [] }]
  const after = [
    { viewColumn: 1, tabs: [tab('bash', new FakeTerminalInput())] },
  ]

  // Act
  const isSameModel = tabModelShapeText(before) === tabModelShapeText(after)

  // Assert
  assert.equal(isSameModel, false)
})

// Value: protects=the whole tab model of a lock change, which the editor sends as new objects of the same groups and tabs, reads as unchanged although a tab's preview and unsaved state differ; fails_when=the shape compares objects or flags, so the lock's own report is skipped and the only group's lock is never given back; no_claim=the group the editor names active, which the caller reads apart
test('new objects of the same groups and tabs read as the same tab model', () => {
  // Arrange
  const before = [
    {
      viewColumn: 1,
      tabs: [
        tab(
          'index.ts',
          new FakeTextInput({ toString: () => 'file:///app/index.ts' }),
          { isPreview: true, isDirty: false },
        ),
      ],
    },
    { viewColumn: 2, tabs: [] },
  ]
  const rebuilt = [
    {
      viewColumn: 1,
      tabs: [
        tab(
          'index.ts',
          new FakeTextInput({ toString: () => 'file:///app/index.ts' }),
          { isPreview: false, isDirty: true },
        ),
      ],
    },
    { viewColumn: 2, tabs: [] },
  ]

  // Act
  const isSameModel = tabModelShapeText(before) === tabModelShapeText(rebuilt)

  // Assert
  assert.equal(isSameModel, true)
})

// Value: protects=a group that opened beside the only group makes the whole tab model read as changed; fails_when=the shape leaves groups out, so the model of a group the learner opened is taken for a lock's report; no_claim=a group the editor only renumbers, whose model shows the same groups
test('a group opened beside the only group reads as a changed tab model', () => {
  // Arrange
  const before = [{ viewColumn: 1, tabs: [] }]
  const after = [
    { viewColumn: 1, tabs: [] },
    { viewColumn: 2, tabs: [] },
  ]

  // Act
  const isSameModel = tabModelShapeText(before) === tabModelShapeText(after)

  // Assert
  assert.equal(isSameModel, false)
})
