import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { isPageOf } from '../utils/isPageOf'
import { nextPagesOf } from '../utils/nextPagesOf'

import { removeTestFolder } from './utils/removeTestFolder'

/** A folder that holds the named files, each empty. */
async function folderWith(
  context: TestContext,
  files: string[],
): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-next-pages-'))
  context.after(() => removeTestFolder(folder))
  for (const file of files) {
    await mkdir(dirname(join(folder, file)), { recursive: true })
    await writeFile(join(folder, file), '')
  }
  return folder
}

// Value: protects=a chat can name any page the application's files answer before Next built it, in both routers; fails_when=groups or slots stay in the address, a public folder keeps the escape of its underscore, or API routes, wrappers and private folders count as pages
test('the pages of an application are read from its files, with the address each one answers', async (context) => {
  // Arrange
  const folder = await folderWith(context, [
    'app/page.tsx',
    'app/layout.tsx',
    'app/(shop)/orders/page.tsx',
    'app/(shop)/orders/[id]/edit/page.jsx',
    'app/(shop)/orders/@list/page.tsx',
    'app/board/@team/settings/page.tsx',
    'app/feed/(..)photo/[id]/page.tsx',
    'app/_parts/page.tsx',
    'app/%5Ftools/page.tsx',
    'app/api/items/route.ts',
    'app/orders/page.md',
    'pages/_app.tsx',
    'pages/api/items.ts',
    'pages/legacy/index.tsx',
    'pages/legacy/[id].tsx',
    'pages/about.tsx',
  ])

  // Act
  const pages = await nextPagesOf(folder)

  // Assert
  assert.deepEqual(pages, [
    { route: '/', router: 'app' },
    { route: '/_tools', router: 'app' },
    { route: '/about', router: 'pages' },
    { route: '/board/settings', router: 'app' },
    { route: '/legacy', router: 'pages' },
    { route: '/legacy/[id]', router: 'pages' },
    { route: '/orders', router: 'app' },
    { route: '/orders/[id]/edit', router: 'app' },
  ])
})

// Value: protects=an application under src/ with page extensions of its own is read the way its Next reads it; fails_when=the folder or the default extensions are assumed, or a short extension leaves a part of the long one in the address
test('pages below src with extensions of the project are found', async (context) => {
  // Arrange
  const folder = await folderWith(context, [
    'src/pages/index.page.tsx',
    'src/pages/cart.page.tsx',
    'src/pages/about.tsx',
  ])

  // Act
  const pages = await nextPagesOf(folder, ['tsx', 'page.tsx'])

  // Assert
  assert.deepEqual(pages, [
    { route: '/', router: 'pages' },
    { route: '/about', router: 'pages' },
    { route: '/cart', router: 'pages' },
  ])
})

const ORDER_ROUTES = ['/orders', '/orders/[id]', '/orders/new']

for (const { says, declared, address, expected } of [
  {
    says: 'a path means that very page, whatever its query and its last slash',
    declared: '/orders/17/',
    address: 'http://localhost:3000/orders/17?tab=1',
    expected: true,
  },
  {
    says: 'a path never means another page of its route',
    declared: '/orders/17',
    address: '/orders/18',
    expected: false,
  },
  {
    says: 'a pattern means every page of the route',
    declared: '/orders/[id]',
    address: '/orders/18',
    expected: true,
  },
  {
    says: 'a pattern does not mean a page that has a file of its own',
    declared: '/orders/[id]',
    address: '/orders/new',
    expected: false,
  },
  {
    says: 'an escaped address is compared as Next reads it',
    declared: '/tags/café',
    address: '/tags/caf%C3%A9',
    expected: true,
  },
  {
    says: 'a pattern written with an escape is compared the same way',
    declared: '/tags/caf%C3%A9/[id]',
    address: '/tags/caf%C3%A9/17',
    expected: true,
  },
  {
    says: 'an address that cannot be read shows no declared page',
    declared: '/orders/[id]',
    address: '/orders/%E0%A4%A',
    expected: false,
  },
  {
    says: 'the root is a page of its own',
    declared: '/',
    address: '/orders',
    expected: false,
  },
])
  // Value: protects=an input or a stop declared for one page is never taken for another one; fails_when=the comparison falls back to the route, or ignores the application's more specific page
  test(`a declared page and an address: ${says}`, () => {
    // Act
    const isPage = isPageOf(declared, address, ORDER_ROUTES)

    // Assert
    assert.equal(isPage, expected)
  })
