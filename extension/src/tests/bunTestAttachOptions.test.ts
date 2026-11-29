import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bunTestAttachOptions } from '../utils/bunTestAttachOptions'

// protects=Cycle 0156 E1's answer for the attach of a Bun test: js-debug skips Node's internals and the test bootstrap's frames, maps a source Bun names from the working folder (`/src/lib.ts`) into it, and keeps a source Bun names by its absolute path in the repository where it is (`<root>/./…`); fails_when=the second override is missing (E1 run 02: a library file outside the working folder then binds only to its transpiled script and pauses without hit ids), the first maps into the repository root instead of the working folder, or the bootstrap's hold shows in the learner's Call Stack; no_claim=js-debug's own reading of the overrides (E1 runs 01 to 03 and the native check show it)
test('a Bun test attach skips the bootstrap and maps working-folder and repository paths of Bun source maps', () => {
  // Arrange
  const paths = {
    workspace: '/Users/learner/repo',
    workingFolder: '/Users/learner/repo/packages/app',
  }

  // Act
  const options = bunTestAttachOptions(
    paths,
    '/Users/learner/.vscode/extensions/laststance.codebook/dist/bunTestBootstrap.js',
  )

  // Assert
  assert.deepEqual(options, {
    skipFiles: [
      '<node_internals>/**',
      '/Users/learner/.vscode/extensions/laststance.codebook/dist/bunTestBootstrap.js',
    ],
    sourceMapPathOverrides: {
      '/*': '/Users/learner/repo/packages/app/*',
      '/Users/learner/repo/*': '/Users/learner/repo/./*',
    },
  })
})
