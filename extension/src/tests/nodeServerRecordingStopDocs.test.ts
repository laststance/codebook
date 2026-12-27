import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { nodeServerConfigSchema } from '../nodeServerConfigSchemas'
import { nodeServerHelp } from '../nodeServerHelp'

import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** A declaration whose first stop goes on by itself and whose second one holds. */
const DECLARATION = {
  version: 1,
  adapter: 'node-server',
  book: { bookId: 'orders', revision: 1, nodeId: 'order', anchorIndex: 0 },
  entry: 'src/server.ts',
  port: 4100,
  request: { method: 'GET', path: '/order' },
  source: {
    path: 'src/orders.ts',
    hash: 'a'.repeat(64),
    line: 24,
    column: 5,
    hold: 'record',
  },
  inspections: [{ path: 'total', mode: 'value', required: true }],
  additionalStops: [
    {
      path: 'src/orders.ts',
      hash: 'a'.repeat(64),
      line: 40,
      column: 5,
      anchorIndex: 0,
      inspections: [{ path: 'total', mode: 'value', required: true }],
    },
  ],
}

// protects=a chat that knows `hold` from the stops of a page's run and declares it on a stop of a server run: it means the same there; fails_when=the field is refused, invented for a stop without it, or takes a word the run does not know; no_claim=what a run does with it
test('a stop of a node-server declaration takes the hold of a stop of a page run, and stays a holding one without it', () => {
  // Arrange
  const withHold = (hold: unknown): unknown => ({
    ...DECLARATION,
    source: { ...DECLARATION.source, hold },
  })

  // Act
  const parsed = nodeServerConfigSchema.parse(DECLARATION)
  const accepted = ['record', 'explain', 'skip', true].map(
    (hold) => nodeServerConfigSchema.safeParse(withHold(hold)).success,
  )

  // Assert
  assert.equal(parsed.source.hold, 'record')
  assert.equal(parsed.additionalStops?.[0]?.hold, undefined)
  assert.deepEqual(accepted, [true, true, false, false])
})

// protects=when a chat uses it and what it does then: only where the source shows a limit, with the explanation behind the answer; fails_when=the help loses the rule, the place the stops are read, the default, or claims a cause for a failure; no_claim=how a chat words it
test('the node-server help says when a stop is recorded without a hold and that the explanation follows the answer', () => {
  // Arrange
  const { recordedStops, walkthrough, limits } = nodeServerHelp()

  // Act
  const missing = [
    [recordedStops.when, 'AbortSignal.timeout'],
    [recordedStops.when, 'statement_timeout'],
    [recordedStops.when, 'a transaction'],
    [recordedStops.when, 'a stop that holds is the default'],
    [recordedStops.explainAfter, 'explain nodeServer.recordedStops'],
    [recordedStops.explainAfter, 'One with heldBecause waited for a Continue'],
    [recordedStops.staysHeld, 'stepped to it'],
    [recordedStops.staysHeld, 'nodeServer.pause.heldBecause'],
    [recordedStops.staysHeld, 'after the last answer is held as unattributed'],
    [recordedStops.heldNotice, 'after 3 s or more of it'],
    [
      recordedStops.heldNotice,
      'Codebook does not know the cause, so name none',
    ],
    [walkthrough.join('\n'), 'A stop with hold: "record" needs no continue'],
    [limits.join('\n'), 'declare hold: "record" (see recordedStops)'],
  ].filter(([text, phrase]) => !text!.includes(phrase!))

  // Assert
  assert.equal(recordedStops.minimumApi, '1.72')
  assert.deepEqual(missing, [])
})

// protects=the chat that reads only the skill, and the learner who reads the README: both know it, from which API on, and what a long hold means; fails_when=a rule or a sentence that the product shows is missing; no_claim=how a chat behaves in a host
test('the skill and the README tell from API 1.72 on about a recorded stop and about a long hold', async () => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )

  // Act
  const missingFromSkill = [
    '`hold: "record"` works there too (API 1.72 or later)',
    'explain `nodeServer.recordedStops` after the answer',
    '`heldNotice` names how long',
  ].filter((phrase) => !skill.includes(phrase))
  const missingFromReadme = [
    '**Record a server stop without pausing (MCP API 1.72).**',
    'Codebook recorded stop 1 (src/routes/items.ts:24) and let the server run on after 130 ms.',
    'when you stepped to the line',
    '`nodeServer.pause.heldBecause`',
    'A line that work reaches only after the last answer holds as well',
    '**How long stops held a request (MCP API 1.72).**',
    "Stops held the server for 14.9 s of this request, and the application's own limits (timeouts, deadlines) went on meanwhile; Codebook cannot tell whether that changed the outcome.",
    'The server stood here for 0.13 s while Codebook recorded this stop, then it ran on by itself.',
  ].filter((phrase) => !readme.includes(phrase))

  // Assert
  assert.deepEqual(missingFromSkill, [])
  assert.deepEqual(missingFromReadme, [])
})
