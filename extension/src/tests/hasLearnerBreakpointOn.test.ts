import assert from 'node:assert/strict'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import { hasLearnerBreakpointOn } from '../utils/hasLearnerBreakpointOn'

/** A breakpoint of the editor on line 3 of a file, as far as the question reads it. */
function breakpointOnLineThree(enabled: boolean): vscode.Breakpoint {
  const breakpoint: unknown = {
    id: 'learner-1',
    enabled,
    location: {
      uri: { fsPath: '/repo/shared/names.js' },
      range: { start: { line: 2, character: 0 } },
    },
  }
  return breakpoint as vscode.Breakpoint
}

// Value: protects=a breakpoint that the learner switched off holds nobody up; fails_when=it counts as theirs, and a pause of Codebook's own stop in a shared file stays open; seam=the editor's list; no_claim=the editor's own handling of it
test('a breakpoint that is switched off is none of the learner on that line', () => {
  // Arrange
  const place = { path: '/repo/shared/names.js', line: 3 }
  // Act
  const answers = [true, false].map((isOn) =>
    hasLearnerBreakpointOn([breakpointOnLineThree(isOn)], place),
  )
  // Assert
  assert.deepEqual(answers, [true, false])
})
