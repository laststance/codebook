import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chooseWikiQuestionModel } from '../utils/chooseWikiQuestionModel'
import type { WikiModelChoice } from '../utils/storedWikiConversation'

const FAST_OF_COPILOT = { id: 'fast', name: 'Fast', vendor: 'copilot' }
const FAST_OF_ACME = { id: 'fast', name: 'Fast', vendor: 'acme' }
const AUTO = { id: 'auto', name: 'Auto', vendor: 'copilot' }

/** Chooses as a learner who takes the entry of one vendor each time the editor's list is shown. */
async function choose(
  models: (typeof AUTO)[],
  conversation: { model: WikiModelChoice | undefined },
  takenVendor?: string,
): Promise<{ model: typeof AUTO; lists: string[][] }> {
  const lists: string[][] = []
  const model = await chooseWikiQuestionModel(
    models,
    conversation,
    async (items) => {
      lists.push(items.map(({ label, description }) => label + description))
      return items.find(({ description }) => description === takenVendor)
    },
  )
  return { model, lists }
}

// Bug: the second question of a conversation sent the source to another provider's model of the same id.
test('the next question goes to the model of the provider the learner picked, although another provider offers one of the same id', async () => {
  // Arrange
  const conversation: { model: WikiModelChoice | undefined } = {
    model: undefined,
  }
  const models = [FAST_OF_COPILOT, FAST_OF_ACME]
  await choose(models, conversation, 'acme')

  // Act
  const next = await choose(models, conversation)

  // Assert
  assert.equal(next.model, FAST_OF_ACME)
  assert.deepEqual(next.lists, [])
})

// Bug: a picked model the editor no longer offered was replaced by another without a word.
test('a picked model the editor offers no more is asked for again, also when the editor could choose by itself', async () => {
  // Arrange
  const conversation = { model: { vendor: 'acme', id: 'fast' } }

  // Act
  const next = await choose(
    [AUTO, FAST_OF_COPILOT],
    conversation,
    FAST_OF_COPILOT.vendor,
  )

  // Assert
  assert.deepEqual(next.lists, [['Autocopilot', 'Fastcopilot']])
  assert.deepEqual(conversation.model, { vendor: 'copilot', id: 'auto' })
})

// Bug: a learner who picked nothing was asked for a model although the editor has one that chooses.
test('without a picked model the editor’s Auto answers and is not kept, and a closed list starts no question', async () => {
  // Arrange
  const conversation: { model: WikiModelChoice | undefined } = {
    model: undefined,
  }

  // Act
  const { model, lists } = await choose([FAST_OF_ACME, AUTO], conversation)

  // Assert
  assert.equal(model, AUTO)
  assert.deepEqual(lists, [])
  assert.equal(conversation.model, undefined)
  await assert.rejects(
    choose([FAST_OF_ACME], conversation),
    /No editor model was selected/,
  )
})

// Bug: a model with "auto" somewhere in its name was taken for the one that chooses by itself, and the learner was never asked.
test('a model whose name only holds the word Auto is not chosen without asking', async () => {
  // Arrange
  const automation = { id: 'automation', name: 'Fast Auto', vendor: 'acme' }

  // Act
  const asked = await choose(
    [automation, FAST_OF_COPILOT],
    { model: undefined },
    'copilot',
  )
  const chosen = await choose([automation, AUTO], { model: undefined })

  // Assert
  assert.equal(asked.lists.length, 1)
  assert.equal(asked.model, FAST_OF_COPILOT)
  assert.deepEqual(chosen.lists, [])
  assert.equal(chosen.model, AUTO)
})
