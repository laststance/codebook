import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { test } from 'node:test'

import {
  filePathsOfSource,
  projectSourceOverrides,
} from '../utils/filePathsOfSource'

for (const { says, source, buildFolder, platform, paths } of [
  {
    says: 'a source with its whole path',
    source: 'file:///work/shop/app/%5Bid%5D/page.tsx',
    buildFolder: '/work/shop/.next/dev',
    platform: 'darwin',
    paths: ['/work/shop/app/[id]/page.tsx'],
  },
  {
    says: 'a source of the Edge runtime, which can begin at every folder around the build',
    source: 'turbopack:///[project]/shop/middleware.ts',
    buildFolder: '/work/shop/.next',
    platform: 'linux',
    paths: [
      '/work/shop/.next/shop/middleware.ts',
      '/work/shop/shop/middleware.ts',
      '/work/shop/middleware.ts',
      '/shop/middleware.ts',
    ],
  },
  {
    says: 'the same on Windows',
    source: 'turbopack:///[project]/middleware.ts',
    buildFolder: 'C:\\shop\\.next',
    platform: 'win32',
    paths: [
      'C:\\shop\\.next\\middleware.ts',
      'C:\\shop\\middleware.ts',
      'C:\\middleware.ts',
    ],
  },
  {
    says: "a source of Turbopack's own runtime",
    source: 'turbopack:///[turbopack]/shared/runtime-utils.ts',
    buildFolder: '/work/shop/.next',
    platform: 'darwin',
    paths: [],
  },
] as const)
  // Value: protects=a pause in middleware.ts of Next 15.5 to 16.4 is known as the learner's file; fails_when=a source without its folder is no file, or one of the bundler's own counts as the project's
  test(`the files of ${says} are found`, () => {
    // Act, Assert
    assert.deepEqual(filePathsOfSource(source, buildFolder, platform), paths)
  })

// Value: protects=the debugger places a stop whose map begins at the root of a workspace, wherever that is; fails_when=only the application's folder is tried, or a wildcard leads other sources astray
test('the debugger is told of the file under every folder that can be the root', () => {
  // Act, Assert
  assert.deepEqual(
    projectSourceOverrides(
      ['/work/apps/shop/lib/session.ts'],
      '/work/apps/shop',
    ),
    {
      'turbopack:///[project]/lib/session.ts': '/work/apps/shop/lib/session.ts',
      'turbopack:///[project]/shop/lib/session.ts':
        '/work/apps/shop/lib/session.ts',
      'turbopack:///[project]/apps/shop/lib/session.ts':
        '/work/apps/shop/lib/session.ts',
      'turbopack:///[project]/work/apps/shop/lib/session.ts':
        '/work/apps/shop/lib/session.ts',
    },
  )
  assert.deepEqual(
    projectSourceOverrides(['C:\\shop\\proxy.ts'], 'C:\\shop', win32),
    {
      'turbopack:///[project]/proxy.ts': 'C:\\shop\\proxy.ts',
      'turbopack:///[project]/shop/proxy.ts': 'C:\\shop\\proxy.ts',
    },
  )
})
