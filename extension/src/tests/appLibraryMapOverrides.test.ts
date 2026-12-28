import assert from 'node:assert/strict'
import { test } from 'node:test'

import { appResolvedPathsOf } from '../utils/appResolvedPathsOf'
import {
  libraryMapOverrides,
  webpackNamedLibraryOverrides,
} from '../utils/libraryMapOverrides'
import { sourceMapTextMayNamePath } from '../utils/sourceMapMayNamePath'
import { webpackNamedOriginalOf } from '../utils/webpackModulePathOf'

const MODERN = {
  builtPath: 'packages/lib/build/modern/core.js',
  builtSha256: 'a'.repeat(64),
  mapSha256: 'b'.repeat(64),
  mapSource: '../../src/core.ts',
}

// protects=AC 1 the path Next writes for a library stop file is the build map's relative entry resolved against the app's package root, once per package root spelling; fails_when=the entry is resolved against the map's folder, or a real path that equals the lexical one is listed twice; no_claim=a real Next compile (E1 measured the rule)
test('the app-resolved path of a build flavour is its map entry resolved against the package root, in each distinct spelling', () => {
  // Arrange
  const roots = ['/var/repo/examples/app', '/private/var/repo/examples/app']
  // Act
  const differing = appResolvedPathsOf(roots, [MODERN])
  const same = appResolvedPathsOf(
    ['/repo/examples/app', '/repo/examples/app'],
    [MODERN],
  )
  // Assert
  assert.deepEqual(differing, {
    'packages/lib/build/modern/core.js': [
      '/var/repo/src/core.ts',
      '/private/var/repo/src/core.ts',
    ],
  })
  assert.deepEqual(same, {
    'packages/lib/build/modern/core.js': ['/repo/src/core.ts'],
  })
})

// protects=AC 1 (D20) the override entries are exact keys, one per app-resolved path, and a path with a wildcard character is left out; fails_when=a wildcard key is built from a library path or a path is missing; no_claim=js-debug's own use of the entries (native check) and the adapter's launch fields (the pause test in libraryAppRouterBrowserStop.test.ts reads them)
test('the override entries are one exact key per app-resolved path and never a wildcard', () => {
  // Arrange
  const entries = [
    {
      appResolvedPaths: ['/repo/src/core.ts', '/private/repo/src/core.ts'],
      checkedOutFile: '/repo/packages/lib/src/core.ts',
    },
    {
      appResolvedPaths: ['/repo/src/*.ts'],
      checkedOutFile: '/repo/packages/lib/src/other.ts',
    },
  ]
  // Act
  const overrides = libraryMapOverrides(entries)
  // Assert
  assert.deepEqual(overrides, {
    '/repo/src/core.ts': '/repo/packages/lib/src/core.ts',
    '/private/repo/src/core.ts': '/repo/packages/lib/src/core.ts',
  })
})

test('a library file that Next before 15 names by webpack’s address is mapped by one exact key for any namespace', () => {
  // Arrange
  const originals = [
    {
      named: '/repo/packages/lib/dist/core.js',
      file: '/repo/packages/lib/dist/core.js',
    },
    { named: '/repo/apps/src/core.ts', file: '/repo/packages/lib/src/core.ts' },
    {
      named: '/repo/packages/lib/dist/*.js',
      file: '/repo/packages/lib/dist/*.js',
    },
  ]
  // Act
  const overrides = webpackNamedLibraryOverrides('/repo/apps/web', originals)
  // Assert
  assert.deepEqual(overrides, {
    'webpack://?:*/../../packages/lib/dist/core.js':
      '/repo/packages/lib/dist/core.js',
    'webpack://?:*/../src/core.ts': '/repo/packages/lib/src/core.ts',
  })
})

test('an original named by webpack’s address is the file relative to the app, and any other name stays as written', () => {
  // Arrange
  const names = [
    'webpack://web/../../packages/lib/src/core.ts?1a2b',
    'webpack://_N_E/./app/page.tsx',
    '/repo/packages/lib/src/core.ts',
    'webpack://web/external commonjs "node:fs"',
  ]
  // Act
  const originals = names.map((name) =>
    webpackNamedOriginalOf('/repo/apps/web', name),
  )
  // Assert
  assert.deepEqual(originals, [
    '/repo/packages/lib/src/core.ts',
    '/repo/apps/web/app/page.tsx',
    '/repo/packages/lib/src/core.ts',
    'webpack://web/external commonjs "node:fs"',
  ])
})

test('another module whose map names the library file by webpack’s address counts as naming it', () => {
  // Arrange
  const mapOf = (source: string): string =>
    JSON.stringify({ sources: [source] })
  const paths = ['/repo/packages/lib/src/core.ts']
  // Act
  const answers = [
    'webpack://web/../../packages/lib/src/core.ts?1a2b',
    'webpack://web/../../packages/lib/src/other.ts?1a2b',
  ].map((source) =>
    sourceMapTextMayNamePath(mapOf(source), paths, '/repo/apps/web'),
  )
  // Assert
  assert.deepEqual(answers, [true, false])
})
