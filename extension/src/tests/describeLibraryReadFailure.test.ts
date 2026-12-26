import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeLibraryReadFailure } from '../utils/describeLibraryReadFailure'

/** Makes the error a failed system call throws. */
const systemError = (code: string): Error =>
  Object.assign(new Error(`${code}: scandir '/private/learning'`), { code })

for (const [failure, error, words] of [
  [
    'a folder the account may not read',
    systemError('EACCES'),
    'This account may not read the folder that holds them. Allow it to read the folder again, then retry. Output › Codebook has the details.',
  ],
  [
    'a failed disk below an error of the store',
    new Error('The library could not be listed.', {
      cause: systemError('EIO'),
    }),
    'The folder that holds them did not answer (EIO). Check that its disk is connected and has room, then retry. Output › Codebook has the details.',
  ],
  [
    'a refusal of Codebook’s own',
    Object.assign(new Error('The study library is being replaced.'), {
      code: 'EVIDENCE_UNAVAILABLE',
    }),
    'The study library is being replaced.',
  ],
] as const)
  // protects=the learner reads a system call and its path in place of what to do.
  test(`the library tells what to do about ${failure}`, () => {
    // Act, Assert
    assert.equal(
      describeLibraryReadFailure(error, 'The study library is being replaced.'),
      words,
    )
  })
