import assert from 'node:assert/strict'
import { test } from 'node:test'

import { keptRequestPathOf } from '../utils/keptRequestPathOf'

const CODE = 'made-up-code-0001'

for (const { says, address, path } of [
  {
    says: 'keeps its path where the code stands in the query alone',
    address: `/callback?code=${CODE}&tab=orders`,
    path: '/callback',
  },
  {
    says: 'keeps its path for a code that was sent percent-encoded',
    address: '/callback?code=made%2Dup-code-0001',
    path: '/callback',
  },
  {
    says: 'keeps no path that holds the code itself',
    address: `/callback/${CODE}?code=${CODE}`,
    path: '/[masked]',
  },
  {
    says: 'keeps no path beside another secret in the query',
    address: `/callback?code=${CODE}&key=hunter2-and-more`,
    path: '/[masked]',
  },
])
  // Value: protects=the learner reads which address of the application a sign-in service led back to, and no code of it; fails_when=the code in the query hides the path, as a drive of Cycle 0204 part 3 showed (`/[masked]`), or another secret no longer does
  test(`a request with which another site leads back ${says}`, () => {
    // Arrange
    const secrets = [CODE, 'hunter2-and-more']

    // Act
    const kept = keptRequestPathOf(new URL(address, 'http://localhost:3000'), {
      maskers: [
        (text) =>
          secrets.reduce(
            (shown, secret) => shown.replaceAll(secret, '[masked]'),
            text,
          ),
      ],
      learnerSecrets: secrets,
      sentBack: [CODE],
    })

    // Assert
    assert.equal(kept, path)
  })
