import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test } from 'node:test'

import {
  NODE_SERVER_HISTORY_DIRECTORY,
  NODE_TEST_HISTORY_DIRECTORY,
} from '../constants'
import { StudyError } from '../errors'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { createHarness } from './helpers'
import {
  openServerRepository,
  HANDLER_SOURCE_TEXT,
} from './utils/nodeServerHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { writeServerHistory } from './utils/sealedServerHistory'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

// protects=one unreadable profile folder leaves the other profile listed and names only its own profile as unavailable; fails_when=the listing rejects and hides the readable profile; no_claim=the library's reporting of the failure
test('an unreadable server history folder leaves the test histories listed and marks only the server profile unavailable', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(context)
  await mkdir(learningDirectory, { recursive: true })
  // A regular file where the server folder belongs cannot be listed.
  await writeFile(join(learningDirectory, NODE_SERVER_HISTORY_DIRECTORY), 'x')
  await mkdir(join(learningDirectory, NODE_TEST_HISTORY_DIRECTORY), {
    recursive: true,
  })

  // Act
  const listing = await repository.listByProfile()

  // Assert
  assert.deepEqual(listing.servers, [])
  assert.deepEqual(
    listing.unavailable.map((profile) => profile.profile),
    ['node-server'],
  )
})

// protects=a server study id sent through the Study pane's material message is saved in the server store; fails_when=the save goes to the test store and answers not found; no_claim=the material's rendering
test('learning material saved for a server study id is kept with the server history', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { repository } = await openServerRepository(context)
  const { header, sequences } = await writeServerHistory(repository)
  harness.service.nodeHistoryStore = repository.testHistories
  harness.service.nodeHistoryRepository = repository

  // Act
  const material = await harness.service.explainNodeHistory({
    studyId: header.studyId,
    expectedRevision: 0,
    content: {
      question: 'How does the server create an item?',
      title: 'Creating an item',
      summary: 'The handler stops once.',
      participants: [{ id: 'server', label: 'Handler' }],
      steps: [
        {
          id: 'stop',
          from: 'server',
          to: 'server',
          label: 'Stop',
          explanation: 'The handler stops at its first line.',
          evidence: 'observed',
          reference: {
            type: 'stop',
            sequence: sequences.stops[0]!,
            sourceHash: sha256(HANDLER_SOURCE_TEXT),
          },
        },
      ],
    },
  })

  // Assert
  assert.equal(material.revision, 1)
  assert.equal(
    (await repository.serverHistories.readLearningMaterial(header.studyId))
      ?.revision,
    1,
  )
})

// protects=a cumulative events URI (events/through/<n>), which only server histories serve, answers a test history with the not-found shape the resources use for an unknown resource; fails_when=it answers an invalid-cursor error or a page; no_claim=a test history's own events/<sequence> detail (nodeTestHistoryLeanEvents)
test('a cumulative events URI of a test history is answered as an unknown resource', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { repository } = await openServerRepository(context)
  harness.service.nodeHistoryStore = repository.testHistories
  harness.service.nodeHistoryRepository = repository
  const { studyId } = await saveTwoStopNodeHistory(repository.testHistories)

  // Act
  const refusal = await readResource(
    harness.service,
    `codebook://node-history/${studyId}/events/through/3`,
  ).catch((error: unknown) => error)

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'NOT_FOUND')
  assert.equal(refusal.message, 'Unknown resource.')
})

// protects=a value a later request carried, which the chat read at the stop that made it, does not reach the disk with the explanation or with the words of its figures; fails_when=a saved text, title or label holds it; no_claim=a value no run of this window carried
test('an explanation and a figure that quote a carried value are saved with the value masked', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { repository } = await openServerRepository(context)
  const { header, sequences } = await writeServerHistory(repository, {
    declaredStops: 1,
    hits: [
      [0, 1],
      [0, 2],
    ],
  })
  harness.service.nodeHistoryStore = repository.testHistories
  harness.service.nodeHistoryRepository = repository
  await harness.service.registerLearnerSecrets(['cartValue1234'])

  // Act
  const material = await harness.service.explainNodeHistory({
    studyId: header.studyId,
    expectedRevision: 0,
    content: {
      question: 'How does the server open a cart?',
      title: 'Opening a cart',
      summary: 'The handler names the cart cartValue1234.',
      participants: [{ id: 'server', label: 'Handler' }],
      steps: [
        {
          id: 'stop',
          from: 'server',
          to: 'server',
          label: 'Stop',
          explanation: 'cartId is cartValue1234 here.',
          evidence: 'observed',
          reference: {
            type: 'stop',
            sequence: sequences.stops[0]!,
            sourceHash: sha256(HANDLER_SOURCE_TEXT),
          },
        },
      ],
    },
    explainers: [
      {
        id: 'cart',
        kind: 'trace-table',
        title: 'The cart cartValue1234',
        point: 'It stays cartValue1234 at both stops.',
        columns: [{ label: 'cartValue1234', fact: 'id' }],
        rows: sequences.stops.map((stop) => ({ stop, label: 'cartValue1234' })),
      },
    ],
  })

  // Assert
  assert.equal(JSON.stringify(material).includes('cartValue1234'), false)
  const saved = await repository.serverHistories.readLearningMaterial(
    header.studyId,
  )
  assert.equal(saved?.content.summary, 'The handler names the cart [masked].')
  const figures = await repository.serverHistories.readSavedExplainers(
    header.studyId,
    1,
  )
  assert.equal(figures?.records[0]?.title, 'The cart [masked]')
  assert.equal(JSON.stringify(figures).includes('cartValue1234'), false)
})
