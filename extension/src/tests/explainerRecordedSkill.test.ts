import assert from 'node:assert/strict'
import { test } from 'node:test'

import { z } from 'zod'

import {
  readExplainerRecord,
  REPLAY_FIGURE_LIMITS,
} from '../replayFigures/explainerRecords'
import { explainNodeHistorySchema, explainSchema } from '../schemas'

import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** Reads the JSON records the reference shows as examples. */
async function shownRecords(): Promise<Record<string, unknown>[]> {
  const text = await readBundledSkillFile('references/explainer-recorded.md')
  return [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, json]) =>
    JSON.parse(json ?? ''),
  )
}

// Value: protects=a chat that writes a figure from the reference alone; fails_when=an example of the reference has a field, a length or a kind that a save refuses, or the reference offers a kind this version does not draw, or hides one it does; why_new=Cycle 0199; seam=none
test('every kind this version draws in a replay stands in the reference with an example that a save reads', async () => {
  // Act
  const records = await shownRecords()
  const read = records.map((record) => readExplainerRecord(record, 2))
  const drawnKinds = readExplainerRecord({ id: 'x', kind: 'none' }, 2)

  // Assert
  assert.deepEqual(
    records.map(({ kind }) => kind),
    [
      'trace-table',
      'carry',
      'state-machine-replay',
      'place-your-bets',
      'scenario-switch',
      'operation-state-chain',
      'flow-dots',
    ],
  )
  assert.deepEqual(
    read.map(({ status }) => status),
    ['known', 'known', 'known', 'known', 'known', 'known', 'known'],
  )
  assert.deepEqual(drawnKinds, {
    status: 'wrong',
    problems: [
      'kind: “none” is no figure of a saved replay; it draws trace-table, carry, state-machine-replay, place-your-bets, scenario-switch, operation-state-chain, flow-dots.',
    ],
  })
})

// Value: protects=a chat that plans the figures of a long run; fails_when=the reference leaves out how many figures and values a replay takes, or names others than a save checks, so the chat learns them from a refusal; why_new=0.2.196 review; seam=none
test('the reference names how many figures and values a replay takes', async () => {
  // Act
  const text = await readBundledSkillFile('references/explainer-recorded.md')

  // Assert
  assert.ok(
    text.includes(
      'A replay takes at most 24 figures, with at most 600 values and gaps together.',
    ),
  )
  assert.equal(REPLAY_FIGURE_LIMITS.records, 24)
  assert.equal(REPLAY_FIGURE_LIMITS.cells, 600)
})

// Value: protects=every chat's tool list from the formats of figures, which stand in the reference; fails_when=the save tool's schema grows a field of a kind; why_new=Cycle 0199, "The tool's schema stays small"; seam=none
test('both save tools describe their figures as a list of records and no more', () => {
  // Act
  const [schema, browserSchema] = [explainNodeHistorySchema, explainSchema].map(
    (tool) => z.toJSONSchema(tool, { io: 'input' }).properties?.explainers,
  )

  // Assert
  assert.deepEqual(browserSchema, schema)
  assert.deepEqual(schema, {
    description:
      "Optional figures of the saved explanation (Explainer Patterns), drawn from the recorded values of this run: a list of records. Read references/explainer-recorded.md in Codebook's skill folder for the kinds and their fields. They are saved with the content or the learningSummary of the same call. Leave the field out to keep the figures the replay has; [] takes them away.",
    maxItems: 24,
    type: 'array',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        kind: { type: 'string' },
        title: { type: 'string' },
        point: { type: 'string' },
      },
      additionalProperties: {},
    },
  })
})

// Value: protects=a chat that saves an explanation and never opens the reference; fails_when=SKILL.md no longer sends it there before a save; why_new=Cycle 0199; seam=none
test('SKILL.md sends the chat to the formats of recorded figures before it saves a run', async () => {
  // Act
  const line = (await readBundledSkillFile('SKILL.md'))
    .split('\n')
    .find((text) => text.startsWith('**Figures in a saved explanation.**'))

  // Assert
  assert.equal(
    line,
    '**Figures in a saved explanation.** Before you save a run, read `references/explainer-recorded.md` whole: a figure shows how recorded values change sooner than a paragraph. Add one only if it answers the question.',
  )
})

// Value: protects=the learner who asked to guess first and reads the answer in the chat's own message, or in a title; fails_when=the reference no longer tells the chat to keep both free of it; why_new=Cycle 0213, seen natively in Cursor: the chat wrote the recorded values below its questions; seam=none; no_claim=what a chat makes of it (native check)
test('the reference tells a chat to keep the answer of a question out of its words and its message', async () => {
  // Act
  const text = await readBundledSkillFile('references/explainer-recorded.md')

  // Assert
  assert.match(
    text,
    /Ask in words that do not hold the answer: the title and the question of the explanation, `title` and `question` stand there before the guess\./,
  )
  assert.match(
    text,
    /do not write the answer in your message before they have guessed/,
  )
})
