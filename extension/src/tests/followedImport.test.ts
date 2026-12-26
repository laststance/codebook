import assert from 'node:assert/strict'
import { test } from 'node:test'

import { followedImport } from '../utils/followedImport'

/** Follows an import in a workspace of an app and a package. */
function followed(
  specifier: string,
  dependencies?: ReadonlySet<string>,
): string {
  const files = [
    'apps/web/app/page.tsx',
    'apps/web/app/layout.tsx',
    'apps/web/src/lib/data.ts',
    'apps/web/components/Button.tsx',
    'apps/admin/src/lib/data.ts',
    'packages/time/src/index.ts',
    'packages/time/src/day.ts',
    'prisma/client.ts',
  ]
  const target = followedImport(specifier, 'apps/web/app/page.tsx', {
    paths: new Map(files.map((path) => [path, path])),
    packages: new Map([['@acme/time', 'packages/time']]),
    ...(dependencies && { dependencies }),
  })
  return target.kind === 'file' ? target.path : target.kind
}

// Value: protects=the reader of a figure of imports; fails_when=an import of the project is taken for one of a package, or leads to a file of the same name in another app; why_new=Cycle 0211; seam=an invented workspace
test('an import leads to its file: beside it, from the root of its own app, and in a package of the workspace', () => {
  // Act / Assert
  assert.equal(followed('./layout'), 'apps/web/app/layout.tsx')
  assert.equal(followed('@/lib/data'), 'apps/web/src/lib/data.ts')
  assert.equal(followed('~/lib/data'), 'apps/web/src/lib/data.ts')
  assert.equal(followed('$lib/data'), 'apps/web/src/lib/data.ts')
  assert.equal(followed('@components/Button'), 'apps/web/components/Button.tsx')
  assert.equal(followed('@acme/time'), 'packages/time/src/index.ts')
  assert.equal(followed('@acme/time/day'), 'packages/time/src/day.ts')
})

// Value: protects=the sentence that says how many imports could not be followed; fails_when=a package is counted as a lost file, or a lost file is passed over in silence; why_new=Cycle 0211; seam=an invented workspace
test('a package and a file without code are told apart from a file of the project that nobody finds', () => {
  // Act / Assert
  assert.equal(followed('react'), 'package')
  assert.equal(followed('@tanstack/query-core'), 'package')
  assert.equal(followed('$app/navigation'), 'package')
  assert.equal(followed('node:fs'), 'package')
  assert.equal(followed('./page.module.css'), 'package')
  assert.equal(followed('./generated/client'), 'lost')
  assert.equal(followed('@/lib/missing'), 'lost')
  assert.equal(followed('@acme/time/missing'), 'lost')
})

// Value: protects=the reader of a matrix that says “nothing leads back”; fails_when=an import by a folder of the project's own configuration is taken for a package and passed over in silence, or a package is taken for a file with a similar name; why_new=Cycle 0211; seam=an invented workspace with its manifests
test('with the manifests, an import is a package only when one lists it', () => {
  // Arrange
  const listed = new Set(['react', '@prisma/client', '@types/geojson'])

  // Act / Assert
  assert.equal(followed('react', listed), 'package')
  assert.equal(followed('react/jsx-runtime', listed), 'package')
  assert.equal(followed('geojson', listed), 'package')
  assert.equal(followed('fs/promises', listed), 'package')
  assert.equal(followed('virtual:pages', listed), 'package')
  assert.equal(followed('$app/navigation', listed), 'package')
  assert.equal(followed('@prisma/client', listed), 'package')
  assert.equal(
    followed('components/Button', listed),
    'apps/web/components/Button.tsx',
  )
  assert.equal(followed('@ui/Button', listed), 'lost')
  assert.equal(followed('#ui/Button', listed), 'lost')
  assert.equal(followed('screens/Home', listed), 'lost')
})
