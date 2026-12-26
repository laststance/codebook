import assert from 'node:assert/strict'
import { test } from 'node:test'

import { z } from 'zod'

import {
  readExplainerRecord,
  REPLAY_FIGURE_LIMITS,
} from '../replayFigures/explainerRecords'
import { explainNodeHistorySchema } from '../schemas'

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
  const read = records.map((record) => readExplainerRecord(record, 1))
  const drawnKinds = readExplainerRecord({ id: 'x', kind: 'none' }, 1)

  // Assert
  assert.deepEqual(
    records.map(({ kind }) => kind),
    ['trace-table', 'carry'],
  )
  assert.deepEqual(
    read.map(({ status }) => status),
    ['known', 'known'],
  )
  assert.deepEqual(drawnKinds, {
    status: 'wrong',
    problems: [
      'kind: “none” is no figure of a saved replay; it draws trace-table, carry.',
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
test('the save tool describes its figures as a list of records and no more', () => {
  // Act
  const { properties } = z.toJSONSchema(explainNodeHistorySchema, {
    io: 'input',
  })
  const schema = properties?.explainers

  // Assert
  assert.deepEqual(schema, {
    description:
      "Optional figures of the saved explanation (Explainer Patterns), drawn from this history's recorded values: a list of records. Read references/explainer-recorded.md in Codebook's skill folder for the kinds and their fields. Leave it out to keep the figures the replay has; [] takes them away.",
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
    '**Figures in a saved explanation.** Before you save a run (except `repository-browser`), read `references/explainer-recorded.md` whole: a figure shows how recorded values change sooner than a paragraph. Add one only if it answers the question.',
  )
})
