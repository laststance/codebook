import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { discoverStaticPages } from '../utils/discoverStaticPages'
import {
  firstBareImport,
  judgeStaticPage,
  readStaticPageReadiness,
  staticPageEntryFile,
} from '../utils/readStaticPageReadiness'

import { folderWith } from './utils/folderWith'
import { createStaticPageRepository } from './utils/staticPageFixture'

// Value: protects=AC 1 a plain page whose scripts exist as written (and whose imports are URLs) is listed ready with its entry file; fails_when=a servable page is listed not ready or loses its entry; no_claim=that a browser runs the page (no browser here)
test('a page whose files exist and whose imports are URLs is listed ready with its entry file', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context)
  // Act
  const readiness = await readStaticPageReadiness(repository.pageFolder)
  // Assert
  assert.deepEqual(readiness, { ready: true, missing: [], entry: 'index.html' })
})

// Value: protects=AC 1 a page that names a script file the folder lacks is listed not ready with needs-bundler and the first offending reference; fails_when=the page is listed ready, or the gap does not name the reference; no_claim=that the named file would build with any bundler
test('a page whose script src is not a file of the folder is listed needs-bundler naming that reference', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context, {
    'index.html':
      '<!doctype html><html><body><script type="module" src="/src/main.tsx"></script><script src="other.js"></script></body></html>',
  })
  // Act
  const readiness = await readStaticPageReadiness(repository.pageFolder)
  const { problem } = await judgeStaticPage(repository.pageFolder, '/')
  // Assert
  assert.deepEqual(readiness, {
    ready: false,
    missing: ['needs-bundler: /src/main.tsx'],
    entry: 'index.html',
  })
  assert.deepEqual(problem, {
    gap: 'needs-bundler',
    reference: '/src/main.tsx',
    kind: 'missing-file',
  })
})

// Value: protects=AC 1 an inline module script that imports a bare specifier (only a bundler resolves it) is listed needs-bundler naming the specifier; fails_when=a bare import is listed ready, or a relative or URL import is refused; no_claim=imports deeper than one level
test('an inline module script importing a bare specifier is listed needs-bundler, a relative or URL import is not', async (context) => {
  // Arrange
  const bare = await createStaticPageRepository(context, {
    'index.html':
      '<!doctype html><script type="module">\nimport { createBox } from "statebox"\ncreateBox()\n</script>',
  })
  const sideEffect = await createStaticPageRepository(context, {
    'index.html':
      '<!doctype html><script type="module">\nimport \'left-pad\'\n</script>',
  })
  const fine = await createStaticPageRepository(context, {
    'index.html':
      '<!doctype html><script type="module">\nimport { a } from "./main.js"\nimport("https://unpkg.com/x@1/a.js")\n</script>',
  })
  // Act
  const results = await Promise.all(
    [bare, sideEffect, fine].map((repository) =>
      readStaticPageReadiness(repository.pageFolder),
    ),
  )
  // Assert
  assert.deepEqual(
    results.map((result) => result.missing),
    [['needs-bundler: statebox'], ['needs-bundler: left-pad'], []],
  )
})

// Value: protects=AC 1 a same-origin module script that imports a bare specifier is found one level deep; fails_when=only the entry page is read; no_claim=imports of that script's own imports
test('a same-origin module script that imports a bare specifier makes the page needs-bundler', async (context) => {
  // Arrange
  const repository = await createStaticPageRepository(context, {
    'main.js': 'import dayjs from "dayjs"\nwindow.day = dayjs()\n',
  })
  // Act
  const { problem } = await judgeStaticPage(repository.pageFolder, '/')
  // Assert
  assert.deepEqual(problem, {
    gap: 'needs-bundler',
    reference: 'dayjs',
    kind: 'bare-import',
  })
})

// Value: protects=AC 1 an entry path naming a file the folder lacks is listed no-entry-page, a named entry that exists is ready, and an app of another adapter is listed not-a-static-page; fails_when=either is listed ready; no_claim=that the other adapter can run the app
test('a missing entry file is no-entry-page, a named existing entry is ready and a Vite app is not-a-static-page', async (context) => {
  // Arrange
  const empty = await createStaticPageRepository(context, {
    'other.html': '<html><script>run()</script></html>',
  })
  const viteApp = await createStaticPageRepository(context, {
    'package.json': JSON.stringify({ devDependencies: { vite: '^8.0.0' } }),
  })
  // Act
  const { problem: notThere } = await judgeStaticPage(
    empty.pageFolder,
    '/missing.html',
  )
  const { problem: named } = await judgeStaticPage(
    empty.pageFolder,
    '/other.html',
  )
  const { problem: vite } = await judgeStaticPage(viteApp.pageFolder, '/')
  // Assert
  assert.deepEqual(notThere, { gap: 'no-entry-page', entry: 'missing.html' })
  assert.equal(named, undefined)
  assert.deepEqual(vite, { gap: 'not-a-static-page', adapter: 'vite-dev' })
})

// Value: protects=AC 1 the entry path names an .html file inside the folder and nothing else; fails_when=a path with a dot segment or another extension is accepted as the entry; no_claim=the browser's navigation to it
test('the entry path maps to an .html file inside the folder only', () => {
  // Arrange
  const paths = ['/', '/demo/page.html?x=1', '/../x.html', '/script.js']
  // Act
  const files = paths.map(staticPageEntryFile)
  // Assert
  assert.deepEqual(files, [
    'index.html',
    'demo/page.html',
    undefined,
    undefined,
  ])
})

// Value: protects=AC 1 the bare-import finder reads static, side-effect, export-from and dynamic imports and ignores relative, absolute and URL specifiers; fails_when=a form of import is missed or a relative import is flagged; no_claim=code in comments or strings
test('the bare-import finder reads every import form and ignores paths and URLs', () => {
  // Arrange
  const forms = [
    "import { a } from 'pkg'",
    "import 'pkg'",
    "export * from 'pkg'",
    "const lazy = import('pkg')",
  ]
  const ignored = [
    "import a from './a.js'",
    "import a from '../a.js'",
    "import a from '/a.js'",
    "import a from 'https://unpkg.com/x@1/a.js'",
  ]
  // Act
  const found = forms.map((form) => firstBareImport(form))
  const skipped = ignored.map((form) => firstBareImport(form))
  // Assert
  assert.deepEqual(found, ['pkg', 'pkg', 'pkg', 'pkg'])
  assert.deepEqual(skipped, [undefined, undefined, undefined, undefined])
})

// Value: protects=status lists the plain pages wherever the project keeps them, nearest to the root first, each with its own readiness, without the apps of other adapters; fails_when=a folder's name or depth hides a page, an app of another adapter is listed, or the readiness is not per page; no_claim=that a browser runs a listed page
test('the discovery lists the pages of any folder with their readiness and skips other adapters apps', async (context) => {
  // Arrange
  const { folder: root, dispose } = await folderWith({
    'handbook/site/pages/start/index.html':
      '<!doctype html><p>Hi</p><script>greet()</script>',
    'needs/index.html': '<script src="/src/main.tsx"></script>',
    'vite-app/index.html': '<html></html>',
    'vite-app/package.json': JSON.stringify({ dependencies: { vite: '1' } }),
  })
  context.after(() => dispose())
  // Act
  const discovery = await discoverStaticPages(root)
  // Assert
  assert.deepEqual(discovery, {
    rootIsApp: false,
    packages: [
      {
        packageRoot: 'needs',
        ready: false,
        missing: ['needs-bundler: /src/main.tsx'],
        entry: 'index.html',
      },
      {
        packageRoot: 'handbook/site/pages/start',
        ready: true,
        missing: [],
        entry: 'index.html',
      },
    ],
    packagesTruncated: false,
  })
})

// Value: protects=codebook_status answers in its time beside one folder with very many pages, and says that the list of pages is not whole; fails_when=the clock is asked only between folders, so that one folder holds the answer up; no_claim=how long one page takes
test('one folder with many pages does not outlast the time for the list of plain pages', async (context) => {
  // Arrange: a clock that goes on by one second whenever it is asked.
  const { folder: root, dispose } = await folderWith(
    Object.fromEntries(
      Array.from({ length: 60 }, (_, page) => [
        `handbook/page-${page}.html`,
        '<!doctype html><p>Read on</p>',
      ]),
    ),
  )
  context.after(() => dispose())
  let seconds = 0
  // Act
  const discovery = await discoverStaticPages(root, {
    now: () => (seconds += 1) * 1_000,
    timeoutMs: 30_000,
  })
  // Assert
  assert.deepEqual(discovery, {
    rootIsApp: false,
    packages: [],
    packagesTruncated: true,
    packagesTruncatedReason: 'deadline',
  })
  assert.ok(seconds < 60, `the clock was asked ${seconds} times`)
})

// Value: protects=the HTML file that an application's build fills is not offered as a page of its own, also with a snippet in it, while a plain page of the same kind of repository is; fails_when=public/index.html or src/index.html of a bundled application is listed, or a start serves it; no_claim=a template that a project keeps in another place
test('the template of a bundled application is no plain page, whatever tool fills it', async (context) => {
  // Arrange
  const template =
    '<!doctype html><script>window.dataLayer = []</script><div id="root"></div>'
  const packageOf = (name: string): string =>
    JSON.stringify({ devDependencies: { [name]: '1' } })
  const { folder: root, dispose } = await folderWith({
    'shop/package.json': packageOf('react-scripts'),
    'shop/public/index.html': template,
    'desk/package.json': packageOf('@vue/cli-service'),
    'desk/public/index.html': template,
    'maps/package.json': packageOf('@angular/core'),
    'maps/src/index.html': template,
    'notes/package.json': packageOf('html-webpack-plugin'),
    'notes/src/index.html': template,
    'notes/demo/index.html': template,
  })
  context.after(() => dispose())
  // Act
  const discovery = await discoverStaticPages(root)
  const { problem } = await judgeStaticPage(
    join(root, 'desk/public'),
    '/',
    root,
  )
  // Assert
  assert.deepEqual(
    discovery.packages.map(({ packageRoot, ready }) => [packageRoot, ready]),
    [['notes/demo', true]],
  )
  assert.deepEqual(problem, {
    gap: 'not-a-static-page',
    templateOf: '@vue/cli-service',
  })
})

// Value: protects=a plain demo page below a repository whose own application is bundled: it stands in a folder called public or src of its own and runs as written; fails_when=the tool the repository's root declares refuses every page with such a folder name; no_claim=an Angular workspace, whose applications lie below its package
test('a plain page in a public folder of its own is offered beside a bundled application', async (context) => {
  // Arrange
  const { folder: root, dispose } = await folderWith({
    'package.json': JSON.stringify({ dependencies: { 'react-scripts': '5' } }),
    'public/index.html': '<!doctype html><div id="root"></div>',
    'docs/demo/public/index.html': '<!doctype html><script>demo()</script>',
  })
  context.after(() => dispose())
  // Act
  const discovery = await discoverStaticPages(root)
  // Assert
  assert.deepEqual(discovery.packages, [
    {
      packageRoot: 'docs/demo/public',
      ready: true,
      missing: [],
      entry: 'index.html',
    },
  ])
})

// Value: protects=a page without any script is not called ready, and a folder whose index has none is listed with its page that has one; fails_when=the chat starts a page that has nothing to pause in; no_claim=code in event attributes
test('a page that loads no script is not ready, and the folder offers the page that does', async (context) => {
  // Arrange
  const { folder: root, dispose } = await folderWith({
    'about/index.html': '<!doctype html><p>About</p>',
    'demo/index.html': '<!doctype html><a href="slider.html">Slider</a>',
    'demo/slider.html': '<!doctype html><script>slide()</script>',
    // Data for search engines and a script in a comment are no code a browser runs.
    'shop/index.html':
      '<!doctype html><script type="application/ld+json">{}</script><!-- <script>old()</script> -->',
    'shop/cart.html': '<!doctype html><script>cart()</script>',
  })
  context.after(() => dispose())
  // Act
  const discovery = await discoverStaticPages(root)
  // Assert
  assert.deepEqual(discovery.packages, [
    {
      packageRoot: 'about',
      ready: false,
      missing: ['no-script'],
      entry: 'index.html',
    },
    { packageRoot: 'demo', ready: true, missing: [], entry: 'slider.html' },
    { packageRoot: 'shop', ready: true, missing: [], entry: 'cart.html' },
  ])
})

// Value: protects=a folder without an index.html is listed with its first whole page, the root included, while a folder of templates alone is not; fails_when=a demo page of another name is hidden, or a fragment is offered as a page; no_claim=a template that is a whole page by its text
test('a folder without index.html is listed with its first whole page, a folder of fragments is not', async (context) => {
  // Arrange
  const { folder: root, dispose } = await folderWith({
    'slider.html': '<!DOCTYPE html><script>slide()</script>',
    'demo/a-row.html': '<li>{{ name }}</li>',
    'demo/zoom.html': '<html><script>zoom()</script></html>',
    'views/row.html': '<li>{{ name }}</li>',
  })
  context.after(() => dispose())
  // Act
  const discovery = await discoverStaticPages(root)
  // Assert
  assert.deepEqual(discovery, {
    rootIsApp: true,
    ready: true,
    missing: [],
    entry: 'slider.html',
    packages: [
      { packageRoot: 'demo', ready: true, missing: [], entry: 'zoom.html' },
    ],
    packagesTruncated: false,
  })
})

// Value: protects=a list of pages that was cut says why; fails_when=the pages past the number vanish without a word; no_claim=the number itself
test('a list of more pages than status names is reported as cut', async (context) => {
  // Arrange
  const { folder: root, dispose } = await folderWith(
    Object.fromEntries(
      Array.from({ length: 51 }, (_, index) => [
        `page${String(index).padStart(2, '0')}/index.html`,
        '<html></html>',
      ]),
    ),
  )
  context.after(() => dispose())
  // Act
  const discovery = await discoverStaticPages(root)
  // Assert
  assert.equal(discovery.packages.length, 50)
  assert.equal(discovery.packages[49]?.packageRoot, 'page49')
  assert.equal(discovery.packagesTruncated, true)
  assert.equal(discovery.packagesTruncatedReason, 'limit')
})
