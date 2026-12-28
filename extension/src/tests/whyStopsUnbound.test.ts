import assert from 'node:assert/strict'
import { test } from 'node:test'

import { lldbRunWordsOf } from '../utils/lldbRunWords'
import { whyStopsUnbound } from '../utils/whyStopsUnbound'

// Value: protects=a chat that corrects the declaration for a wrong reason: a PHP line was checked with PHP before the question, so only its breakpoint can be missing, while nobody checked the line of a compiled test; fails_when=PHP's line is blamed, or the line of a compiled program is not; no_claim=a breakpoint of the learner on the line (ownedPhpTestRun.test.ts, debuggedLaravelServer.test.ts)
test('a stop without a breakpoint blames the line only where nobody checked it', () => {
  // Act
  const php = whyStopsUnbound(lldbRunWordsOf('laravel-dev'), [])
  const rust = whyStopsUnbound(lldbRunWordsOf('rust-test'), [])

  // Assert
  assert.equal(
    php,
    "The stop's breakpoint was removed while the run started. The server did not run. Start again, and leave the breakpoints of the stops in place.",
  )
  assert.equal(
    rust,
    "Either the compiled test binary holds no code on that line, or the stop's breakpoint was removed. The test did not run. Declare each stop on a line that holds a statement the test executes.",
  )
})
