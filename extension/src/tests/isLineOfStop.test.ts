import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isLineOfLearner } from '../utils/isLineOfStop'

for (const { first, isLearners, what } of [
  { first: '/* note */ first()', isLearners: false, what: 'code' },
  { first: '/* a */ /* b */ first()', isLearners: false, what: 'code' },
  { first: '/* note */ /x/.test(name)', isLearners: false, what: 'code' },
  { first: '/* note */', isLearners: true, what: 'nothing that runs' },
  { first: '/* note */ // more', isLearners: true, what: 'nothing that runs' },
  { first: '// first()', isLearners: true, what: 'nothing that runs' },
])
  // Value: protects=a pause that is not the learner's runs on by itself, although they have a breakpoint on the statement before it, and a breakpoint that the debugger moved down from a comment stays theirs; fails_when=a comment in front of code makes the line count as empty, or a comment line counts as code; no_claim=where a real debugger moves a breakpoint
  test(`a breakpoint on "${first}" holds ${what}, so a pause on the next line is ${isLearners ? '' : 'not '}the learner's`, () => {
    // Act
    const answer = isLineOfLearner(
      { path: 'a.js', text: `${first}\nsecond()\n` },
      2,
      (line) => line === 1,
    )
    // Assert
    assert.equal(answer, isLearners)
  })
