import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chromeExtensionLearningMaterialContentSchema } from '../chromeExtensionLearningSchemas'
import { StudyError } from '../errors'
import { parseExplanation } from '../utils/parseExplanation'

/** The explanation of a run in a made-up extension, whose steps cite two stops. */
function explanationCiting(contexts: (string | undefined)[]) {
  return {
    question: 'What becomes of a title that is too long?',
    title: 'The title is cut',
    summary: 'The popup cuts the title before it saves it.',
    participants: [
      { id: 'popup', label: 'Popup' },
      { id: 'store', label: 'Storage' },
    ],
    steps: contexts.map((context, index) => ({
      id: `step-${index}`,
      from: 'popup',
      to: 'store',
      label: 'Save',
      explanation: 'The title goes to the storage.',
      evidence: 'observed',
      reference: {
        type: 'stop',
        sequence: index + 1,
        sourceHash: 'a'.repeat(64),
        ...(context === undefined ? {} : { context }),
      },
    })),
  }
}

// Value: protects=a chat that leaves a field out of a citation reads which one and that nothing was lost; fails_when=it reads that the study failed and that it should stop the run, as a parse error answered; seam=none; no_claim=that the chat then saves it
test('an explanation whose stops lack their context names each place and asks for the same save again', () => {
  // Arrange
  const content = explanationCiting([undefined, 'page', undefined])
  // Act
  const refusal = refusalOf(() =>
    parseExplanation(chromeExtensionLearningMaterialContentSchema, content),
  )
  // Assert
  assert.equal(refusal.code, 'INVALID_REFERENCE')
  assert.equal(
    refusal.message,
    'The explanation was not saved: steps[0].reference.context is missing; steps[2].reference.context is missing.',
  )
  assert.match(refusal.describe().recovery, /^Nothing was saved/)
})

// protects=one that fits is given back as it is, and a long list of faults stays readable; fails_when=a right explanation is refused, or the refusal grows with every step
test('an explanation that fits is given back, and one with many faults names six of them and counts the rest', () => {
  // Arrange
  const right = explanationCiting(['service-worker'])
  const wrong = explanationCiting(Array.from({ length: 9 }, () => undefined))
  // Act
  const parsed = parseExplanation(
    chromeExtensionLearningMaterialContentSchema,
    right,
  )
  const refusal = refusalOf(() =>
    parseExplanation(chromeExtensionLearningMaterialContentSchema, wrong),
  )
  // Assert
  assert.equal(parsed.steps.length, 1)
  assert.equal(refusal.message.match(/ is missing/g)?.length, 6)
  assert.match(refusal.message, /; and 3 more\.$/)
})

/** Gives the refusal that a parse throws. */
function refusalOf(parse: () => unknown): StudyError {
  try {
    parse()
  } catch (error) {
    if (error instanceof StudyError) return error
    throw error
  }
  throw new Error('The explanation was taken.')
}
