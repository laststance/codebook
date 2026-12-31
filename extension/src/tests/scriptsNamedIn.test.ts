import assert from 'node:assert/strict'
import { test } from 'node:test'

import { scriptsNamedIn } from '../utils/scriptsNamedIn'

/** Lists the names of the scripts that a `dev` script leads to. */
const namesBehind = (dev: string, names: readonly string[]): string[] =>
  scriptsNamedIn(
    { name: 'dev', text: dev },
    Object.fromEntries(names.map((name) => [name, 'next dev'])),
  ).map(({ name }) => name)

// Value: protects=the editor goes on while a repository that nobody has read yet is looked at; fails_when=a pattern of many stars is tried in every way it can be cut, which takes years for this one
test('a pattern of many stars is judged at once', () => {
  // Arrange
  const pattern = `${'*a'.repeat(40)}*b`

  // Act
  const names = [
    ...namesBehind(`run-p ${pattern}`, ['a'.repeat(200)]),
    ...namesBehind(`pnpm run "/^${'.*a'.repeat(40)}.*b$/"`, ['a'.repeat(200)]),
    ...namesBehind(`run-p ${pattern}`, [`${'a'.repeat(200)}b`]),
  ]

  // Assert
  assert.deepEqual(names, [`${'a'.repeat(200)}b`])
})

for (const { dev, names, meant } of [
  {
    dev: 'run-p dev:**:watch*',
    names: ['dev:web:watcher', 'dev:web:watch:all', 'dev:web:build'],
    meant: ['dev:web:watcher'],
  },
  {
    dev: 'run-p dev:*:web',
    names: ['dev:next:web', 'dev:next:old:web', 'dev::web'],
    meant: ['dev:next:web', 'dev::web'],
  },
  {
    dev: 'pnpm run "/web/"',
    names: ['dev:web:next', 'web', 'dev:docs'],
    meant: ['dev:web:next', 'web'],
  },
])
  // Value: protects=the scripts that a runner starts are the ones whose bundler counts; fails_when=one star and two are not told apart in one pattern, or an open pattern is taken for a closed one
  test(`the dev script "${dev}" names ${meant.join(' and ')}`, () => {
    // Act
    const named = namesBehind(dev, names)

    // Assert
    assert.deepEqual(named, meant)
  })
