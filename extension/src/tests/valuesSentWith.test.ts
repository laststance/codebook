import assert from 'node:assert/strict'
import { test } from 'node:test'

import { valuesSentWith } from '../utils/valuesSentWith'

const CALLBACK = 'http://localhost:3000/callback'

for (const { says, request, values } of [
  {
    says: 'in its address',
    request: { url: `${CALLBACK}?code=made%2Dup.code-000001&tab=a%2Db` },
    // A long one also as it was sent, which the callback can read as well.
    values: ['made-up.code-000001', 'made%2Dup.code-000001', 'a-b'],
  },
  {
    says: 'behind the #',
    request: { url: CALLBACK, urlFragment: '#access_token=made-up.code' },
    values: ['made-up.code'],
  },
  {
    says: 'in a form',
    request: { url: CALLBACK, postData: 'code=made-up.code&state=made+up' },
    values: ['made-up.code', 'made up'],
  },
  {
    says: 'in a form of parts',
    request: {
      url: CALLBACK,
      postData:
        '------made-up-line\r\nContent-Disposition: form-data; name="code"\r\n\r\nmade-up.code\r\n------made-up-line\r\nContent-Disposition: form-data; name="note"\r\n\r\ntwo\r\nlines\r\n------made-up-line--\r\n',
    },
    values: ['made-up.code', 'two\r\nlines'],
  },
  {
    says: 'in a form whose text begins like one of parts',
    request: { url: CALLBACK, postData: '--mode=return&code=made-up.code' },
    values: ['return', 'made-up.code'],
  },
  { says: 'nowhere', request: { url: CALLBACK }, values: [] },
])
  // Value: protects=what a sign-in service sends the visitor back with is known whole, however it is sent; fails_when=a form of parts is read as one text, whose pieces are too short to be hidden, or the fragment is left out
  test(`the values that a request carries ${says} are listed`, () => {
    // Act
    const listed = valuesSentWith(request)

    // Assert
    assert.deepEqual(listed, values)
  })
