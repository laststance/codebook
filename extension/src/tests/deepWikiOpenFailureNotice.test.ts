import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deepWikiOpenFailureNotice } from '../utils/deepWikiOpenFailureNotice'

// Value: protects=the Open DeepWiki failure notice of a reason that already ends its sentence, which the learner reads with one full stop before the next step; fails_when=the notice adds a full stop to every reason, so a reason ending with "." is shown with two ("..") before "Run Codebook: Generate LLM Wiki"; why_new=CR2-4; seam=none; no_claim=a reason ending with "!", "?" or "…" (only the full stop is read)
test('the Open DeepWiki failure notice shows a reason that ends with a full stop with that one full stop before the next step', () => {
  // Arrange
  const failure = new Error('The Wiki folder could not be read.')

  // Act
  const notice = deepWikiOpenFailureNotice(failure, false)

  // Assert
  assert.equal(
    notice,
    'Codebook could not open DeepWiki: Error: The Wiki folder could not be read. Run Codebook: Generate LLM Wiki in this project, then retry.',
  )
})

// Value: protects=the Open DeepWiki failure notice of a reason without a full stop, which still ends its sentence before the next step; fails_when=the fix for a reason that ends with "." drops the full stop of every reason, so the reason runs into "Run Codebook: Generate LLM Wiki"; why_new=CR2-4 (the other half); seam=none; no_claim=a path refusal (WikiPathRefusedError), whose own repair step ends the notice
test('the Open DeepWiki failure notice ends a reason without a full stop with one before the next step', () => {
  // Arrange
  const failure = new Error('Missing manifest')

  // Act
  const notice = deepWikiOpenFailureNotice(failure, false)

  // Assert
  assert.equal(
    notice,
    'Codebook could not open DeepWiki: Error: Missing manifest. Run Codebook: Generate LLM Wiki in this project, then retry.',
  )
})

// Value: protects=the next step of a learner whose Wiki is there and does not open: the command that repairs it; fails_when=the notice sends them to Generate LLM Wiki, which answers that a Wiki exists and offers the update
test('the Open DeepWiki failure notice names Update LLM Wiki where a Wiki exists', () => {
  // Arrange
  const failure = new Error('Its entry page (index.html) does not exist.')

  // Act
  const notice = deepWikiOpenFailureNotice(failure, true)

  // Assert
  assert.equal(
    notice,
    'Codebook could not open DeepWiki: Error: Its entry page (index.html) does not exist. Run Codebook: Update LLM Wiki in this project, then retry.',
  )
})
