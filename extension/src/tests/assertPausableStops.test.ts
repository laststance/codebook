import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { assertPausableStops } from '../utils/assertPausableStops'

// Protects: a chat that cites a schema and declares it as a stop hears so before an application, a build or a dialog starts.
test('a stop in a file no debugger pauses in is refused with the file and what to do instead', () => {
  // Act
  const refuse = (): void =>
    assertPausableStops([{ path: 'src/main.ts' }, { path: 'db/schema.sql' }])

  // Assert
  assert.throws(refuse, (error) => {
    assert.ok(error instanceof StudyError)
    assert.equal(error.code, 'INVALID_CONFIGURATION')
    assert.match(error.message, /^A run cannot pause in db\/schema\.sql: /)
    assert.match(error.message, /cite the file in the article without a stop/)
    return true
  })
})

// Protects: every kind of run keeps the files it pauses in, a command without an extension among them.
test('stops in the languages of the runs, in an inline script of a page and in a file without an extension pass', () => {
  // Arrange
  const paths = [
    'src/main.ts',
    'src/View.tsx',
    'lib/index.mjs',
    'src/Door.svelte',
    'src/Door.vue',
    'index.html',
    'crates/core/src/lib.rs',
    'app/Door.swift',
    'src/Cart.php',
    'scripts/build.sh',
    'scripts/check',
  ]

  // Act / Assert
  assert.doesNotThrow(() =>
    assertPausableStops(paths.map((path) => ({ path }))),
  )
})
