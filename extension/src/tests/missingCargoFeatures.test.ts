import assert from 'node:assert/strict'
import { test } from 'node:test'

import { missingCargoFeatures } from '../utils/missingCargoFeatures'

/** A package whose default turns on `bundle`, and that in turn `minify` and a feature of `serde`. */
const CLI = {
  name: 'cli',
  features: {
    default: ['bundle'],
    bundle: ['minify', 'serde/std'],
    minify: [],
    serde: ['dep:serde'],
    viz: [],
  },
}

// protects=the learner is not asked to agree to a run Cargo will refuse; fails_when=a feature that is off passes, or one the declaration turns on is named
test('a required feature that nothing turns on is missing', () => {
  assert.deepEqual(missingCargoFeatures(CLI, ['minify', 'viz'], {}), ['viz'])
  assert.deepEqual(
    missingCargoFeatures(CLI, ['minify', 'viz'], { noDefaultFeatures: true }),
    ['minify', 'viz'],
  )
  assert.deepEqual(
    missingCargoFeatures(CLI, ['viz'], { features: ['viz'] }),
    [],
  )
  // Cargo takes the package's own name before a feature too.
  assert.deepEqual(
    missingCargoFeatures(CLI, ['viz'], { features: ['cli/viz'] }),
    [],
  )
  assert.deepEqual(
    missingCargoFeatures(CLI, ['viz'], { allFeatures: true }),
    [],
  )
})

// protects=no program is refused that Cargo would build; fails_when=the table is taken for all Cargo knows
test('what the feature table cannot decide is not missing', () => {
  // A feature of a dependency, and the optional dependency that `serde/std` turns on.
  assert.deepEqual(missingCargoFeatures(CLI, ['serde/derive', 'serde'], {}), [])
  // A dev-dependency by path can depend on this package and turn its features on.
  assert.deepEqual(
    missingCargoFeatures(
      { ...CLI, dependencies: [{ kind: 'dev', path: '/repo/crates/testing' }] },
      ['viz'],
      {},
    ),
    [],
  )
  assert.deepEqual(
    missingCargoFeatures(
      {
        ...CLI,
        dependencies: [
          { kind: null, path: '/repo/crates/core' },
          { kind: 'dev' },
        ],
      },
      ['viz'],
      {},
    ),
    ['viz'],
  )
})
