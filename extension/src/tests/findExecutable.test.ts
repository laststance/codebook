import assert from 'node:assert/strict'
import { chmodSync, mkdirSync } from 'node:fs'
import { test } from 'node:test'

import { findExecutable } from '../utils/findExecutable'

import { folderWith } from './utils/folderWith'

// Value: protects=a program is found as the learner's terminal finds it: the first file of PATH that may be run, under the name of its link; fails_when=a folder of that name, a file that may not be run or a relative part of PATH is taken; no_claim=aliases and functions of a shell
test('the first program of PATH is found, and a folder of that name or a file nobody may run is passed over', async (context) => {
  // Arrange
  const place = await folderWith({ 'b/php': '', 'c/php': '', 'd/php': '' })
  context.after(() => place.dispose())
  mkdirSync(place.at('a/php'), { recursive: true })
  chmodSync(place.at('b/php'), 0o644)
  const searchPath = ['c', place.at('a'), place.at('b'), place.at('c')].join(
    ':',
  )

  // Act
  const found = await findExecutable('php', `${searchPath}:${place.at('d')}`)
  const none = await findExecutable('php', place.at('a'))
  const byPath = await findExecutable(place.at('d/php'), '')

  // Assert
  assert.equal(found, place.at('c/php'))
  assert.equal(none, undefined)
  assert.equal(byPath, place.at('d/php'))
})
