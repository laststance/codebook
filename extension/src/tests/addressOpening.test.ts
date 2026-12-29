import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AddressOpening } from '../configuredBrowserRun/addressOpening'

const URL = 'http://localhost:3000/orders'

/** An opening whose answer of Chrome the test sends itself. */
function openingOrders() {
  const asked: string[] = []
  let answer = (_answer: object): void => undefined
  const opening = new AddressOpening(new AbortController().signal)
  let outcome: { failure: string | undefined } | undefined
  const opened = opening
    .open(
      {
        request: (async (_method: string, { url }: { url: string }) => {
          asked.push(url)
          return new Promise((resolve) => {
            answer = resolve
          })
        }) as unknown as Parameters<AddressOpening['open']>[0]['request'],
      },
      URL,
    )
    .then((failure) => {
      outcome = { failure }
      return failure
    })
  return {
    opening,
    opened,
    asked,
    answer: (value: object): void => answer(value),
    outcome: () => outcome,
  }
}

for (const { says, steps } of [
  { says: 'Chrome answers first', steps: ['answer', 'document'] },
  { says: 'the document comes first', steps: ['document', 'answer'] },
] as const)
  // Value: protects=a result is read in the page that was opened, never in the one before; fails_when=Chrome's answer alone counts, or a document that came before it is missed
  test(`an address stands open once its document has come, when ${says}`, async () => {
    // Arrange
    const { opening, opened, answer, asked, outcome } = openingOrders()
    const send = {
      answer: (): void => answer({ frameId: 'main', loaderId: 'new' }),
      document: (): void => opening.noteDocument('new'),
    }

    // Act
    opening.noteDocument('another')
    send[steps[0]]()
    await new Promise(setImmediate)
    const afterTheFirst = [opening.isUnderWay, outcome()]
    send[steps[1]]()
    const failure = await opened

    // Assert
    assert.deepEqual(afterTheFirst, [true, undefined])
    assert.equal(failure, undefined)
    assert.equal(opening.isUnderWay, false)
    assert.deepEqual(asked, [URL])
  })

for (const { says, value, reason } of [
  {
    says: 'a download',
    value: { frameId: 'main', loaderId: 'new', isDownload: true },
    reason: 'it answered with no page',
  },
  {
    says: 'an answer without a new document',
    value: { frameId: 'main' },
    reason: 'it answered with no page',
  },
  {
    says: 'a refused connection',
    value: {
      frameId: 'main',
      loaderId: 'new',
      errorText: 'net::ERR_CONNECTION_REFUSED',
    },
    reason: 'net::ERR_CONNECTION_REFUSED',
  },
])
  // Value: protects=the learner is not told that a page came which nobody saw; fails_when=the answer counts as a new page
  test(`${says} opens no page`, async () => {
    // Arrange
    const { opened, answer, opening } = openingOrders()

    // Act
    answer(value)
    const failure = await opened

    // Assert
    assert.equal(failure, reason)
    assert.equal(opening.isUnderWay, false)
  })
