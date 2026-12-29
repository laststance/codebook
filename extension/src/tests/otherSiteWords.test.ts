import assert from 'node:assert/strict'
import { test } from 'node:test'

import { otherSiteWords } from '../utils/otherSiteWords'

const WAITS =
  'the page is still on another site, where Codebook sends nothing. When that site waits for somebody to sign in, '

for (const { says, isUnreachable, startedWith, words } of [
  {
    says: 'sends a visitor whose saved sign-in is over there once more',
    isUnreachable: false,
    startedWith: 'saved',
    words: `${WAITS}sign in there once more with Codebook: Set Up Saved Session…, and start again.`,
  },
  {
    says: 'names the setup where no session was saved',
    isUnreachable: false,
    startedWith: 'none-saved',
    words: `${WAITS}do that once with Codebook: Set Up Saved Session…, and start again.`,
  },
  {
    says: 'names the field that keeps the saved session away',
    isUnreachable: false,
    startedWith: 'declared-fresh',
    words: `${WAITS}do that once with Codebook: Set Up Saved Session…, and start again without session: "fresh", which knows no sign-in.`,
  },
  {
    says: 'sends nobody into a setup that a run with a packageRoot does not use',
    isUnreachable: false,
    startedWith: 'package-root',
    words: `${WAITS}this run cannot pass it: a run with a packageRoot uses no saved session. Explain that part from the source, and say so.`,
  },
  {
    says: 'sends nobody into a setup that such an application does not have',
    isUnreachable: false,
    startedWith: 'none-kept',
    words: `${WAITS}this run cannot pass it: Codebook keeps no saved session for an application of this kind. Explain that part from the source, and say so.`,
  },
  {
    says: 'leads behind a proxy to the setup at its address, which the command does not open',
    isUnreachable: false,
    startedWith: 'behind-proxy',
    words: `${WAITS}sign in there once at the address of your proxy: start a run without session: "fresh" that opens a page behind the sign-in and names the sign-in page in signInPaths, and press Set Up Saved Session… in its notice. Then start this run again.`,
  },
  {
    says: 'asks for no sign-in where the site could not be reached',
    isUnreachable: true,
    startedWith: 'saved',
    words:
      'Chrome could not reach the other site that the page went to. Check the address the application is set up with, and the network, and start again.',
  },
] as const)
  // Value: protects=the chat repairs the run in one step when a sign-in service waits for somebody; fails_when=every run gets the same advice, which a run with session "fresh" or a packageRoot follows into the same failure
  test(`a page that did not come back ${says}`, () => {
    // Act
    const said = otherSiteWords(isUnreachable, startedWith)

    // Assert
    assert.equal(said, words)
  })
