import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { REQUEST_SENDER_EXPRESSION } from '../constants'
import { requestSenderOf } from '../utils/requestSenderOf'

/** Where Next 15 and later keep the request, and where Next 13 and 14 do. */
const CURRENT =
  'next/dist/server/app-render/work-unit-async-storage.external.js'
const EARLIER = 'next/dist/client/components/request-async-storage.external.js'
/** Where they keep that a Server Action runs. */
const CURRENT_ACTION =
  'next/dist/server/app-render/action-async-storage.external.js'
const EARLIER_ACTION =
  'next/dist/client/components/action-async-storage.external.js'

/** What the debugger prints for the expression on a paused frame, with only these modules installed. */
function senderWith(modules: Readonly<Record<string, unknown>>): string {
  const answer: unknown = runInNewContext(REQUEST_SENDER_EXPRESSION, {
    process: {
      mainModule: {
        require: (id: string) => {
          if (id in modules) return modules[id]
          throw new Error(`Cannot find module '${id}'`)
        },
      },
    },
  })
  return typeof answer === 'string' ? `'${answer}'` : String(answer)
}

/** Next's store of the running work, with the headers of its request. */
const storeWith = (store: unknown) => ({ getStore: () => store })
const requestOf = (headers: Record<string, string>) => ({
  type: 'request',
  headers: new Headers(headers),
})

// Value: protects=the values a learner reads belong to the page they opened: Codebook's own request is told from it in every version of Next that a run takes; fails_when=the name that the request carries and the one that is looked for differ, or one of the two stores is not known
test('Codebook’s own request is told from the page’s, and from one whose headers the project wrote anew', () => {
  // Arrange
  const own = requestOf({ 'user-agent': 'node (Codebook)' })
  const page = requestOf({ 'user-agent': 'Mozilla/5.0 Chrome/159.0.0.0' })
  const anew = requestOf({ 'x-nonce': 'a' })
  const current = (store: unknown) => ({
    [CURRENT]: { workUnitAsyncStorage: storeWith(store) },
  })
  const earlier = (store: unknown) => ({
    [EARLIER]: { requestAsyncStorage: storeWith(store) },
  })

  // Act
  const senders = [
    current(own),
    current(page),
    current(anew),
    earlier(own),
    earlier(page),
    // A cached function, a file that is loaded before any request is answered, and a server that is none of Next's.
    current({ type: 'cache' }),
    current(undefined),
    {},
  ].map((modules) => requestSenderOf(senderWith(modules)))

  // Assert
  assert.deepEqual(senders, [
    'codebook',
    'other',
    'unnamed',
    'codebook',
    'other',
    undefined,
    undefined,
    undefined,
  ])
})

// Value: protects=a form whose action redirects goes to the page it names: Next reads the marks of the navigation in the request's headers again after the action, and before 16.5.3 the first look at the headers takes them out; fails_when=the headers of an action's request are looked at, also of one in a Server Component's own file, which webpack keeps in the layer of the pages; seam=getHeaders and createRedirectRenderResult of Next 14.2.35 to 16.2.12, read
test('the headers of a Server Action’s request are left alone, which is the page’s own', () => {
  // Arrange
  let looks = 0
  const store = {
    type: 'request',
    get headers() {
      looks += 1
      return new Headers({ 'user-agent': 'Mozilla/5.0 Chrome/159.0.0.0' })
    },
  }
  const action = { actionAsyncStorage: storeWith({ isAction: true }) }

  // Act
  const senders = [
    {
      [CURRENT]: { workUnitAsyncStorage: storeWith(store) },
      [CURRENT_ACTION]: action,
    },
    {
      [EARLIER]: { requestAsyncStorage: storeWith(store) },
      [EARLIER_ACTION]: action,
    },
  ].map((modules) => requestSenderOf(senderWith(modules)))

  // Assert
  assert.deepEqual(senders, ['other', 'other'])
  assert.equal(looks, 0)
})

// Value: protects=a debugger that gives no answer decides nothing; fails_when=an error text or a missing answer is taken for a sender
test('an answer that names no sender tells nothing', () => {
  // Act
  const senders = [undefined, 'undefined', '', "'codebook and more'"].map(
    requestSenderOf,
  )

  // Assert
  assert.deepEqual(senders, [undefined, undefined, undefined, undefined])
})
